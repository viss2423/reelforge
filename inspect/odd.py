"""Photos that are difficult, made from the free ones: python odd.py <photos dir> <yunet.onnx>
dark-*, bright-*, shot-* (screenshots, drawn here), pano-*, edge-* (somebody at the very edge)."""
import sys, glob, json, os
import numpy as np, cv2
D, YUNET = sys.argv[1], sys.argv[2]
POOL = json.load(open(os.path.dirname(os.path.abspath(__file__)) + '/photos.json', encoding='utf8'))
rng = np.random.default_rng(7)
def put(name, im, i):
    cv2.imwrite(f'{D}/{name}-{i}.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, 92])
def got(*sets):
    out = []
    for k in range(40):
        for s in sets:
            if k < len(POOL[s]):
                im = cv2.imread(f'{D}/{POOL[s][k]["id"]}.jpg')
                if im is not None: out.append(im)
    return out
for i, im in enumerate(got('night', 'hike')[4:14]):
    x = (im.astype(np.float32) / 255) ** 1.6 * 0.33
    put('dark', np.clip(x * 255 + rng.normal(0, 3, im.shape), 0, 255).astype(np.uint8), i)
for i, im in enumerate(got('beach', 'food')[4:14]):
    x = 1 - (1 - im.astype(np.float32) / 255) ** 1.7 * 0.35
    put('bright', np.clip(x * 255, 0, 255).astype(np.uint8), i)
W, H = 1320, 2868
LINES = ['Are you there yet?', 'Two minutes', 'Bring the tickets please', 'See you at the station', 'It is raining again', 'Platform 4, by the clock', 'Perfect, on my way', 'Dinner at eight?', 'Yes! The small place', 'Do not be late']
F = cv2.FONT_HERSHEY_SIMPLEX
def rounded(im, a, b, c, r=48):
    (x, y), (u, v) = a, b
    cv2.rectangle(im, (x + r, y), (u - r, v), c, -1); cv2.rectangle(im, (x, y + r), (u, v - r), c, -1)
    for p in ((x + r, y + r), (u - r, y + r), (x + r, v - r), (u - r, v - r)): cv2.circle(im, p, r, c, -1, cv2.LINE_AA)
some = got('food', 'pets', 'hike')
for i in range(10):
    black = i % 3 == 1; bg, fg, soft = ((0, 0, 0), (255, 255, 255), (44, 44, 46)) if black else ((255, 255, 255), (0, 0, 0), (234, 233, 233))
    im = np.full((H, W, 3), bg, np.uint8)
    cv2.putText(im, '9:41', (110, 130), F, 1.9, fg, 5, cv2.LINE_AA); cv2.rectangle(im, (1130, 88), (1220, 130), fg, 4); cv2.rectangle(im, (1138, 96), (1195, 122), fg, -1)
    cv2.rectangle(im, (W // 2 - 220, H - 34), (W // 2 + 220, H - 20), fg, -1)
    cv2.putText(im, ['Messages', 'Tickets', 'Weather', 'Notes', 'Orders'][i % 5], (70, 330), F, 3, fg, 9, cv2.LINE_AA)
    y = 430
    if i % 2 == 0:
        for k in range(9):
            t = LINES[(k + i) % len(LINES)]; w = 90 + int(len(t) * 34); mine = k % 2
            x = W - w - 60 if mine else 60
            rounded(im, (x, y), (x + w, y + 140), (255, 122, 0) if mine else soft); cv2.putText(im, t, (x + 44, y + 90), F, 1.6, (255, 255, 255) if mine or black else (0, 0, 0), 4, cv2.LINE_AA); y += 220
    else:
        for k in range(7):
            p = some[(i * 7 + k) % len(some)]; s = min(p.shape[:2]); p = cv2.resize(p[:s, :s], (240, 240)); im[y:y + 240, 60:300] = p
            cv2.putText(im, LINES[(k + i) % len(LINES)], (350, y + 100), F, 1.6, fg, 4, cv2.LINE_AA); cv2.putText(im, f'{k + 2} December, {9 + k}:{(k * 13) % 60:02d}', (350, y + 180), F, 1.3, (140, 140, 140), 3, cv2.LINE_AA)
            cv2.line(im, (350, y + 270), (W, y + 270), soft, 3); y += 310
    put('shot', im, i)
i = 0
for n in ('big-valley', 'big-lake', 'big-bay', 'big-dog', 'big-corgi'):
    im = cv2.imread(f'{D}/{n}.jpg')
    if im is None: continue
    h, w = im.shape[:2]; k = 3.7 if i % 2 == 0 else 2.6; ph = int(w / k); y = int((h - ph) * .55); p = im[y:y + ph]
    if p.shape[1] > 8000: p = cv2.resize(p, None, fx=8000 / p.shape[1], fy=8000 / p.shape[1], interpolation=cv2.INTER_AREA)
    put('pano', p, i); i += 1
for im in got('beach', 'hike'):
    if i >= 8: break
    h, w = im.shape[:2]
    if w > h: put('pano', cv2.resize(im[int(h * .3):int(h * .3) + w // 3], None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC), i); i += 1
i = 0; det = cv2.FaceDetectorYN.create(YUNET, '', (320, 320), 0.8)
for im in got('wedding', 'beach', 'food', 'night', 'hike', 'pets'):
    if i >= 16: break
    h, w = im.shape[:2]; det.setInputSize((w, h)); _, fa = det.detect(im)
    if fa is None or not len(fa): continue
    x, y, fw, fh = max(fa, key=lambda q: q[3])[:4]
    if fh < .09 * h: continue
    # The face touches the left or the right edge of the photo, or almost.
    gap = int(fw * (.12, .35)[i % 2])
    if x + fw / 2 > w / 2: p = im[:, :int(min(w, x + fw + gap))]
    else: p = im[:, int(max(0, x - gap)):]
    if p.shape[1] < 420: continue
    put('edge', p, i); i += 1
print({k: len(glob.glob(f'{D}/{k}-*.jpg')) for k in ('dark', 'bright', 'shot', 'pano', 'edge')})
