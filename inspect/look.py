"""Looks at finished films and says what a person would mind. python look.py <out dir> <yunet.onnx>
Every check reads the film itself; the project only says where the cuts are and which photos belong in it."""
import json, os, re, subprocess, sys, glob
import numpy as np, cv2
OUT, YUNET = sys.argv[1], sys.argv[2]
W, H = 360, 640

def sh(*a):
    return subprocess.run(a, capture_output=True)
def frames(film, w, h, extra=''):
    o = sh('ffmpeg', '-v', 'error', '-i', film, '-an', '-vf', f'{extra}scale={w}:{h}', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-').stdout
    return np.frombuffer(o, np.uint8).reshape(-1, h, w, 3)
def steps(film):
    o = sh('ffmpeg', '-v', 'error', '-i', film, '-an', '-vf', 'tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-').stdout.decode()
    return np.array([0.0] + [float(x) for x in re.findall(r'YAVG=([\d.]+)', o)])
def runs(flags):
    """(first, length) of every run of True."""
    out, i = [], 0
    while i < len(flags):
        if flags[i]:
            j = i
            while j < len(flags) and flags[j]: j += 1
            out.append((i, j - i)); i = j
        else: i += 1
    return out
photo_of = lambda i: (re.match(r'^paper-(.+)-(?:t\d+|c\d+-\d+)$', i) or [None, i])[1]

class Reel:
    def __init__(s, d, row):
        s.d, s.row, s.faults, s.facts = d, row, [], {}
        s.film = d + '/film.mp4'
        s.p = json.load(open(d + '/project.json', encoding='utf8'))
        s.assets = {a['id']: a for a in json.load(open(d + '/assets.json', encoding='utf8'))}
        r = json.loads(sh('ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', s.film).stdout)
        v = next(x for x in r['streams'] if x['codec_type'] == 'video')
        s.audio = next((x for x in r['streams'] if x['codec_type'] == 'audio'), None)
        a, b = v['avg_frame_rate'].split('/'); s.fps = float(a) / float(b)
        s.w, s.h = v['width'], v['height']
        s.f = frames(s.film, W, H); s.n = len(s.f)
        s.main = [c for t in s.p['tracks'] if t['kind'] == 'main' for c in t['clips']]
        s.over = [c for t in s.p['tracks'] if t['kind'] == 'overlay' for c in t['clips']]
        s.texts = [c for t in s.p['tracks'] for c in t['clips'] if c['type'] == 'text']
        s.pictures = [c for c in s.main + s.over if c['type'] in ('image', 'video') and not c.get('assetId', '').startswith(('paper-sheet', 'paper-scrap'))]
        s.cuts = sorted({c['start'] for c in s.main if c['start'] > 0})
        s.starts = sorted({c['start'] for c in s.pictures if c['start'] > 0})
    def say(s, kind, weight, text, at=None, frame=None):
        """weight 1..5: how much a person would mind."""
        f = dict(kind=kind, weight=weight, text=text)
        if frame is not None and at is None: at = frame / s.fps
        if at is not None:
            f['at'] = round(at, 2)
            n = f'{s.row["name"]}-{kind}-{len(s.faults)}.jpg'
            i = min(s.n - 1, max(0, round(at * s.fps)))
            cv2.imwrite(f'{OUT}/pictures/{n}', s.f[i][:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, 85]); f['picture'] = n
        s.faults.append(f)

    def length(s):
        want = round(s.row['target'] * s.fps)
        s.facts['frames'] = s.n
        if s.n != want: s.say('length', 5, f'{s.n} frames instead of {want} ({s.n / s.fps:.2f} s for {s.row["target"]} s)')
        if s.audio and abs(float(s.audio.get('duration', 0)) - s.n / s.fps) > 0.12: s.say('length', 3, f'sound lasts {s.audio.get("duration")} s, picture {s.n / s.fps:.2f} s')
    def photos(s):
        seen = {}
        for c in s.pictures: seen.setdefault(photo_of(c['assetId']), []).append((c['start'], c['duration']))
        s.facts['photos'] = len(seen)
        lost = s.row['photos'] - len(seen)
        if lost > 0: s.say('photo missing', 5, f'{lost} of {s.row["photos"]} are not in the reel')
        short = [(k, sum(d for _, d in v)) for k, v in seen.items() if sum(d for _, d in v) < 150_000]
        if short: s.say('photo too short', 3, f'{len(short)} are on screen for less than 0.15 s', at=seen[short[0][0]][0][0] / 1e6)
        m = [c for c in s.main if c['type'] in ('image', 'video')]
        for a, b in zip(m, m[1:]):
            if photo_of(a['assetId']) == photo_of(b['assetId']) and a['type'] == 'image' and s.row['photos'] > 1:
                over = [c for c in s.over if c['type'] != 'text' and abs(c['start'] - b['start']) < 200_000]
                if not over: s.say('same photo twice in a row', 3, 'the next shot is the same photo', at=b['start'] / 1e6)
    def empty(s):
        g = s.f.astype(np.int16).mean(axis=3)
        sd, mean = g.std(axis=(1, 2)), g.mean(axis=(1, 2))
        for i, k in runs(sd < 4):
            # A fade at the very beginning or end is wanted.
            if (i == 0 or i + k == s.n) and k < 0.4 * s.fps: continue
            s.say('empty frame', 5 if k > 2 else 4, f'{k} frames of nothing but {"black" if mean[i] < 16 else "white" if mean[i] > 239 else "one colour"}', frame=i + k // 2)
        # Tiles in which nothing is to be seen, joined to the largest area.
        gx, gy = 9, 16; tw, th = W // gx, H // gy
        area = np.zeros(s.n)
        for i in range(0, s.n, max(1, round(s.fps / 10))):
            t = s.f[i].reshape(gy, th, gx, tw, 3).transpose(0, 2, 1, 3, 4).reshape(gy, gx, -1, 3).astype(np.float32)
            flat = ((t.std(axis=2).max(axis=2) < 3.2)).astype(np.uint8)
            n, _, st, _ = cv2.connectedComponentsWithStats(flat, connectivity=4)
            area[i:i + round(s.fps / 10) + 1] = max([st[j][4] for j in range(1, n)] or [0]) / (gx * gy)
        s.facts['largest empty area'] = round(float(area.max()), 2)
        for i, k in runs(area > 0.4):
            if k > 0.5 * s.fps: s.say('large empty area', 3 if area[i:i + k].max() < 0.55 else 4, f'{area[i:i + k].max():.0%} of the picture is empty for {k / s.fps:.1f} s', frame=i + int(area[i:i + k].argmax()))
    def movement(s):
        d = steps(s.film)
        if len(d) != s.n: s.facts['steps'] = f'{len(d)} for {s.n}'
        marks = {round(t * s.fps / 1e6) + k for t in s.starts for k in (-1, 0, 1)}
        still, jump = [], []
        for i in range(3, len(d) - 3):
            if i in marks: continue
            b, a = np.median(d[i - 3:i]), np.median(d[i + 1:i + 4]); m, x = min(a, b), max(a, b)
            if m > 0.3 and d[i] < m / 3: still.append(i)
            if x > 0.3 and d[i] > 3 * x and d[i] > 1.5: jump.append(i)
        s.facts['standing frames'], s.facts['jumps'] = len(still), len(jump)
        # The longest stretch in which every other frame or so stands still: that is what jerks.
        best, at = 0, 0
        for i in still:
            k = sum(1 for j in still if i <= j < i + s.fps)
            if k > best: best, at = k, i
        s.facts['most standing frames in a second'] = best
        if best >= 5: s.say('jerky', 4 if best >= 8 else 3, f'{best} frames within a second stand still, {len(still)} in the reel', frame=at)
        if jump and len(jump) > 2: s.say('jumps', 2, f'{len(jump)} sudden changes where no cut is', frame=jump[0])
        for i, k in runs(d < 0.02):
            if k > 0.8 * s.fps: s.say('stands still', 3, f'nothing moves for {k / s.fps:.1f} s', frame=i + k // 2)
    def titles(s):
        ass = open(s.dir + '/text.ass', encoding='utf8').read()
        ev = []
        for l in ass.splitlines():
            if not l.startswith('Dialogue:'): continue
            q = l[9:].split(',', 9)
            t = lambda x: sum(float(y) * z for y, z in zip(x.strip().split(':'), (3600, 60, 1)))
            ev.append((t(q[1]), t(q[2]), q[9]))
        clean = lambda x: re.sub(r'\{[^}]*\}', '', x).replace('\\h', ' ')
        words = {w.lower() for c in s.texts for w in re.split(r'\s+', c['text']) if w}
        torn = set()
        for a, b, x in ev:
            for i, line in enumerate((parts := re.split(r'\\[Nn]', clean(x)))[1:]):
                l, r = parts[i].split(' ')[-1], line.split(' ')[0]
                if l and r and l.lower() not in words and any((l + r).lower() in w for w in words): torn.add((l, r, a, b))
        for l, r, a, b in list(torn)[:3]: s.say('torn word', 5, f'"{l} / {r}"', at=(a + b) / 2)
        if not s.texts: return
        fonts = s.fonts
        def drawn(t, colour):
            # The titles alone, at one moment. Black letters are not seen on black, so also on white.
            o = sh('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f'color={colour}:s={W * 2}x{H * 2}:r=30:d=0.1', '-vf',
                   f'format=rgb24,setpts=PTS+{t}/TB,ass={s.dir}/text.ass:fontsdir={s.fonts}', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-').stdout
            return np.frombuffer(o, np.uint8).reshape(H * 2, W * 2, 3).astype(np.int16)
        det = cv2.FaceDetectorYN.create(YUNET, '', (W, H), 0.75)
        for c in s.texts:
            t = c['start'] / 1e6 + c['duration'] * 0.5e-6
            # What the letters cover: on black and on white they look the same.
            cover = 1 - (drawn(t, 'white') - drawn(t, 'black')).mean(axis=2) / 255
            ink = cover > 0.9
            if ink.sum() < 60: continue
            ys, xs = np.where(ink); H2, W2 = ink.shape
            if xs.min() <= 1 or xs.max() >= W2 - 2 or ys.min() <= 1 or ys.max() >= H2 - 2: s.say('title cut off', 5, f'"{c["text"][:40]}" touches the edge', at=t)
            elif xs.min() < 0.02 * W2 or xs.max() > 0.98 * W2: s.say('title at the edge', 2, f'"{c["text"][:40]}"', at=t)
            pic = cv2.resize(s.f[min(s.n - 1, round(t * s.fps))], (W2, H2)).astype(np.float32) / 255
            lum = np.where(pic <= .04045, pic / 12.92, ((pic + .055) / 1.055) ** 2.4) @ np.array([.2126, .7152, .0722])
            core = cv2.erode(ink.astype(np.uint8), np.ones((3, 3))) > 0
            if core.sum() < 40: core = ink
            near = (cv2.dilate(ink.astype(np.uint8), np.ones((25, 25))) > 0) & (cover < 0.05)
            # Column by column: a title half over the sky and half over a dark wall fails where it fails.
            bad = tot = 0
            for x in range(xs.min(), xs.max() + 1, 24):
                a, b = lum[:, x:x + 24][core[:, x:x + 24]], lum[:, x:x + 24][near[:, x:x + 24]]
                if len(a) < 12 or len(b) < 12: continue
                a, b = np.median(a), np.median(b); tot += 1; bad += (max(a, b) + .05) / (min(a, b) + .05) < 2
            if tot and bad / tot > 0.34: s.say('title hard to read', 4, f'"{c["text"][:40]}": too little contrast in {bad / tot:.0%} of its width', at=t)
            fr = s.f[min(s.n - 1, round(t * s.fps))][:, :, ::-1]; _, fa = det.detect(fr)
            small = cv2.resize(ink.astype(np.uint8), (W, H)) > 0
            for q in (fa if fa is not None else []):
                x, y, fw, fh = [int(v) for v in q[:4]]
                box = small[max(0, y):y + fh, max(0, x):x + fw]
                if fh > 0.06 * H and box.size and box.mean() > 0.08: s.say('title over a face', 4, f'"{c["text"][:40]}"', at=t); break
    def faces(s):
        det = cv2.FaceDetectorYN.create(YUNET, '', (W, H), 0.8)
        step = max(1, round(s.fps / 6)); hit = []
        for i in range(0, s.n, step):
            _, fa = det.detect(s.f[i][:, :, ::-1]); cut = False
            for q in (fa if fa is not None else []):
                x, y, w, h = q[:4]
                if h < 0.08 * H: continue
                out = max(0, -x) / w + max(0, x + w - W) / w + max(0, -y) / h + max(0, y + h - H) / h
                if out > 0.12: cut = True
            hit.append(cut)
        for i, k in runs(hit):
            if k * step / s.fps > 0.5: s.say('face cut by the edge', 3, f'for {k * step / s.fps:.1f} s', frame=(i + k // 2) * step)
    def music(s):
        if not s.audio: return s.say('no sound', 5, 'the film has no sound')
        sr = 22050
        a = np.frombuffer(sh('ffmpeg', '-v', 'error', '-i', s.film, '-vn', '-ac', '1', '-ar', str(sr), '-f', 'f32le', '-').stdout, np.float32)
        db = lambda x: 20 * np.log10(max(1e-6, float(np.sqrt(np.mean(x ** 2))) if len(x) else 0))
        if db(a) < -45: return s.say('no sound', 5, f'silent ({db(a):.0f} dB)')
        if db(a[:sr // 4]) < -40:
            on = next((i for i in range(0, len(a), sr // 20) if db(a[i:i + sr // 20]) > -35), 0) / sr
            s.say('music begins late', 4, f'nothing to hear for {on:.1f} s', at=0)
        o = sh('ffmpeg', '-hide_banner', '-i', s.film, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-').stderr.decode()
        lufs = float(re.findall(r'I:\s+(-?[\d.]+) LUFS', o)[-1]); peak = float((re.findall(r'Peak:\s+(-?[\d.]+) dBFS', o) or ['-9'])[-1])
        s.facts['LUFS'], s.facts['peak'] = lufs, peak
        if peak > 0.2: s.say('clipping', 3, f'peak {peak} dB')
        if not -17.5 < lufs < -11.5: s.say('loudness', 3, f'{lufs} LUFS instead of -14')
        for i, k in runs([db(a[j:j + sr // 10]) < -45 for j in range(0, len(a) - sr // 10, sr // 10)]):
            if 3 < k and i * .1 + k * .1 < s.n / s.fps - .6: s.say('hole in the music', 4, f'silent for {k / 10:.1f} s', at=i / 10)
        end = min(len(a), round(s.n / s.fps * sr)); last, before = db(a[end - sr // 40:end]), db(a[end - sr:end - sr // 2])
        s.facts['end'] = f'{last:.0f} dB after {before:.0f} dB'
        if last > before - 6 and last > -30: s.say('music ends hard', 2, f'{last:.0f} dB in the last 25 ms', at=s.n / s.fps - .05)
        import librosa
        env = librosa.onset.onset_strength(y=a, sr=sr, hop_length=256)
        tempo, beats = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=256, units='time')
        if len(beats) > 3:
            half = np.sort(np.concatenate([beats, (beats[1:] + beats[:-1]) / 2]))
            on = librosa.onset.onset_detect(onset_envelope=env, sr=sr, hop_length=256, units='time')
            near = lambda t, g: np.abs(g - t).min() if len(g) else 9
            cuts = [t / 1e6 for t in s.cuts]
            ok = [t for t in cuts if min(near(t, half), near(t, on)) <= 0.06]
            # By chance alone some cuts lie near something heard.
            grid = np.arange(0.2, s.n / s.fps - .2, .01); chance = np.mean([min(near(t, half), near(t, on)) <= .06 for t in grid])
            if cuts:
                s.facts['cuts on something heard'] = f'{len(ok)}/{len(cuts)} (by chance {chance:.0%})'
                if len(cuts) >= 4 and len(ok) / len(cuts) < 0.6: s.say('cuts beside the beat', 3, f'{len(ok)} of {len(cuts)} within 60 ms')
    def look(s, fonts):
        s.dir, s.fonts = s.d, fonts
        for f in (s.length, s.photos, s.empty, s.movement, s.titles, s.faces, s.music):
            try: f()
            except Exception as e: s.faults.append(dict(kind='check broke', weight=0, text=f'{f.__name__}: {type(e).__name__} {e}'))
        n = 12; idx = np.linspace(0, s.n - 1, n).astype(int)
        sheet = np.concatenate([np.concatenate([cv2.resize(s.f[i], (180, 320)) for i in idx[r:r + 6]], axis=1) for r in (0, 6)], axis=0)
        cv2.imwrite(f'{OUT}/sheets/{s.row["name"]}.jpg', sheet[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, 80])
        s.small = np.stack([cv2.resize(s.f[i], (18, 32)) for i in np.linspace(0, s.n - 1, 24).astype(int)]).astype(np.float32)

os.makedirs(OUT + '/pictures', exist_ok=True); os.makedirs(OUT + '/sheets', exist_ok=True)
fonts = (sorted(glob.glob(sys.argv[3] + '/fonts-flat/*')) or [''])[0]
rows = [r for f in sorted(glob.glob(OUT + '/reels-*.json')) for r in json.load(open(f, encoding='utf8'))]
done, kin = [], {}
for r in rows:
    if r.get('error'):
        done.append({**r, 'faults': [dict(kind='no reel', weight=5, text=r['error'])], 'facts': {}}); continue
    try:
        x = Reel(f'{OUT}/{r["name"]}', r); x.look(fonts)
        kin.setdefault(r['case']['name'], []).append(x)
        done.append({**r, 'faults': x.faults, 'facts': x.facts})
    except Exception as e: done.append({**r, 'faults': [dict(kind='check broke', weight=0, text=f'{type(e).__name__} {e}')], 'facts': {}})
    q = done[-1]; print(f'{r["name"]}: idea {r.get("idea")}, song {r.get("song")}, made in {r.get("making")} s, saved in {r.get("saving")} s, {json.dumps(q["facts"])}')
    for f in q['faults']: print('   ', f['weight'], f['kind'], '|', f['text'], '| at', f.get('at'))
# The same wish again: another look?
for name, xs in kin.items():
    if len(xs) < 2: continue
    ideas = [x.row.get('idea') for x in xs]
    dist = [float(np.abs(a.small - b.small).mean()) for i, a in enumerate(xs) for b in xs[i + 1:]]
    print(name, 'ideas', ideas, 'difference', [round(d) for d in dist])
    q = next(d for d in done if d['name'] == xs[0].row['name'])
    if len(set(ideas)) < min(3, len(ideas)): q['faults'].append(dict(kind='same look again', weight=4, text=' '.join(map(str, ideas))))
json.dump(done, open(OUT + '/seen.json', 'w', encoding='utf8'), indent=1, ensure_ascii=False, default=str)
