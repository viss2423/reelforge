/**
 * Professional-looking Auto edits: photo moves framed on the subject (never revealing an
 * edge), Reels typography (sized for the role, balanced lines, inside the platform safe
 * zone, off the subject), and edit styles that are clearly different from each other.
 */
import { describe, expect, it } from 'vitest'
import {
  EDIT_STYLES,
  EDIT_STYLE_IDS,
  SAFE_ZONE,
  TEXT_ROLES,
  assembleAutoEdit,
  capHeight,
  chooseTextY,
  contrastRatio,
  coverSize,
  createProject,
  editStyle,
  evaluate,
  fitText,
  insertAudioClip,
  mainTrack,
  mainTrackLayout,
  photoMotion,
  subjectFocus,
  subjectRects,
  textBlock,
  textRect,
  textSpans,
  validateProject,
  varietyReport,
  type Asset,
  type AssetSubject,
  type AutoEditPlan,
  type EditStyleId,
  type MediaClip,
  type PhotoMove,
  type Project,
  type Rect,
  type TextClip,
  type TextStyle,
} from '../src/index.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const W = 1080
const H = 1920

/** Linear sample of a keyframed property (tracks of one move share their easing). */
const at = (k: MediaClip['transform']['x'], t: number): number => {
  const ks = k.keyframes
  if (!ks.length) return k.value
  if (t <= ks[0]!.t) return ks[0]!.value
  for (let i = 1; i < ks.length; i++)
    if (t < ks[i]!.t) {
      const p = (t - ks[i - 1]!.t) / (ks[i]!.t - ks[i - 1]!.t)
      return ks[i - 1]!.value + (ks[i]!.value - ks[i - 1]!.value) * p
    }
  return ks.at(-1)!.value
}

const subject = (s: Partial<AssetSubject>): AssetSubject => ({
  x: 0.7,
  y: 0.3,
  w: 0.2,
  h: 0.35,
  fx: 0.8,
  fy: 0.45,
  source: 'face',
  faces: 1,
  confidence: 0.9,
  ...s,
})

describe('subject-aware photo motion', () => {
  const moves: PhotoMove[] = ['in', 'out', 'left', 'right', 'up', 'down', 'still']

  it('keeps the subject on screen and never reveals an edge, for every move', () => {
    const cases = [
      { w: 4032, h: 3024, s: subject({ x: 0.72, w: 0.18, fx: 0.81 }) },
      { w: 4032, h: 3024, s: subject({ x: 0.05, w: 0.2, fx: 0.15 }) },
      { w: 3024, h: 4032, s: subject({ x: 0.3, y: 0.7, w: 0.4, h: 0.25, fx: 0.5, fy: 0.8 }) },
      { w: 1920, h: 1080, s: subject({ x: 0.0, y: 0.1, w: 0.25, h: 0.8, fx: 0.12 }) },
    ]
    for (const c of cases)
      for (const move of moves) {
        const f = subjectFocus(c.s)!
        const m = photoMotion({
          move,
          duration: 3 * SEC,
          width: c.w,
          height: c.h,
          focus: f,
          zoom: 0.15,
          travel: 300,
          easing: 'linear',
        })
        const { w, h } = coverSize(c.w, c.h)
        for (let i = 0; i <= 10; i++) {
          const t = (3 * SEC * i) / 10
          const s = evaluate({ value: 1, keyframes: m.scale }, t)
          const x = evaluate({ value: 540, keyframes: m.x }, t)
          const y = evaluate({ value: 960, keyframes: m.y }, t)
          // Covers the canvas: no black bars, no edge.
          expect(x - (w * s) / 2, `${move} left edge`).toBeLessThanOrEqual(0.5)
          expect(x + (w * s) / 2).toBeGreaterThanOrEqual(W - 0.5)
          expect(y - (h * s) / 2).toBeLessThanOrEqual(0.5)
          expect(y + (h * s) / 2).toBeGreaterThanOrEqual(H - 0.5)
          // The subject's centre stays on the canvas.
          const sx = x + (f.x - 0.5) * w * s
          const sy = y + (f.y - 0.5) * h * s
          expect(sx, `${move} subject x`).toBeGreaterThanOrEqual(0)
          expect(sx).toBeLessThanOrEqual(W)
          expect(sy, `${move} subject y`).toBeGreaterThanOrEqual(0)
          expect(sy).toBeLessThanOrEqual(H)
        }
      }
  })

  it('crops a landscape photo around its subject, not the geometric centre', () => {
    for (const fx of [0.15, 0.85]) {
      const box = { x: fx - 0.08, w: 0.16 }
      const f = subjectFocus(subject({ ...box, fx }))!
      const m = photoMotion({
        move: 'still',
        duration: 2 * SEC,
        width: 4000,
        height: 3000,
        focus: f,
        zoom: 0.1,
        travel: 0,
        easing: 'linear',
      })
      const { w } = coverSize(4000, 3000)
      const s = m.scale[0]!.value
      const x = m.x[0]!.value
      // The whole subject box is inside the 1080 px window.
      const left = x + (box.x - 0.5) * w * s
      const right = x + (box.x + box.w - 0.5) * w * s
      expect(left).toBeGreaterThanOrEqual(0)
      expect(right).toBeLessThanOrEqual(W)
      // A centre crop would have missed it.
      expect(Math.abs(x - 540)).toBeGreaterThan(300)
    }
  })

  it('stops a zoom-in before it crops into a large subject', () => {
    const s = subject({ x: 0.2, y: 0.1, w: 0.6, h: 0.8, fx: 0.5, fy: 0.5 })
    const m = photoMotion({
      move: 'in',
      duration: 3 * SEC,
      width: 3024,
      height: 4032,
      focus: subjectFocus(s)!,
      zoom: 0.4,
      travel: 0,
      easing: 'linear',
    })
    const { w, h } = coverSize(3024, 4032)
    const end = m.scale.at(-1)!.value
    expect(end * s.w * w).toBeLessThanOrEqual(W + 1)
    expect(end * s.h * h).toBeLessThanOrEqual(H * 1.01)
  })

  it('takes nobody further over an edge than when the photo stands still, with any move', () => {
    const cases = [
      // Four people across a wide photo: more than an upright screen shows of it.
      { w: 1024, h: 674, s: subject({ x: 0.09, y: 0.06, w: 0.67, h: 0.43, fx: 0.42, fy: 0.23 }) },
      // Two who just fill an upright one, and two at its edges.
      { w: 768, h: 1024, s: subject({ x: 0.06, y: 0.03, w: 0.9, h: 0.49, fx: 0.51, fy: 0.23 }) },
      { w: 3024, h: 4032, s: subject({ x: 0.13, y: 0.3, w: 0.74, h: 0.3, fx: 0.5, fy: 0.4 }) },
      // One at the side.
      { w: 4032, h: 3024, s: subject({ x: 0.85, y: 0.13, w: 0.15, h: 0.3, fx: 0.93, fy: 0.25 }) },
    ]
    for (const [n, c] of cases.entries())
      for (const move of moves)
        for (const o of [{}, { base: 1.2 }, { punchAt: 1.5 * SEC }]) {
          const on = (move: PhotoMove, more: { base?: number; punchAt?: number }) =>
            photoMotion({
              move,
              lockFocus: true,
              duration: 3 * SEC,
              width: c.w,
              height: c.h,
              focus: subjectFocus(c.s)!,
              zoom: 0.12,
              travel: 300,
              easing: 'linear',
              ...more,
            })
          const { w, h } = coverSize(c.w, c.h)
          const over = (m: ReturnType<typeof on>, t: number): number[] => {
            const s = evaluate({ value: 1, keyframes: m.scale }, t)
            const x = evaluate({ value: 540, keyframes: m.x }, t)
            const y = evaluate({ value: 960, keyframes: m.y }, t)
            return [
              -(x + (c.s.x - 0.5) * w * s),
              x + (c.s.x + c.s.w - 0.5) * w * s - W,
              -(y + (c.s.y - 0.5) * h * s),
            ].map((v) => Math.max(0, v))
          }
          const rest = over(on('still', {}), 0)
          const m = on(move, o)
          for (let i = 0; i <= 12; i++)
            for (const [side, v] of over(m, (3 * SEC * i) / 12).entries())
              expect(v, `${n} ${move} ${JSON.stringify(o)} ${side}`).toBeLessThan(rest[side]! + 26)
          // Another move or a smaller one, but not none.
          const ends = [m.scale, m.x, m.y].map((k) => Math.abs(k.at(-1)!.value - k[0]!.value))
          const way = Math.max(ends[0]! * 540, ends[1]!, ends[2]!)
          expect(way > 9 || move === 'still', `${n} ${move} ${way}`).toBe(true)
        }
  })

  it('weak saliency only nudges toward the subject', () => {
    const f = subjectFocus(subject({ source: 'saliency', faces: 0, confidence: 0.1, fx: 0.9 }))!
    expect(f.box).toBeUndefined()
    expect(f.x).toBeGreaterThan(0.5)
    expect(f.x).toBeLessThan(0.9)
  })
})

describe('Reels typography', () => {
  const base = { fontFamily: 'Montserrat', fontWeight: 800, strokeWidth: 6 }

  it('sizes a hook by its rendered cap height, within the role', () => {
    for (const family of ['Montserrat', 'Anton', 'Caveat', 'Playfair Display', 'Bebas Neue']) {
      const style = { ...base, fontFamily: family }
      const fit = fitText('the summer we stopped planning', style, TEXT_ROLES.hook)
      const cap = capHeight({ fontFamily: family, fontSize: fit.fontSize })
      expect(cap, `${family} cap`).toBeGreaterThanOrEqual(TEXT_ROLES.hook.cap[0] - 2)
      expect(cap, `${family} cap`).toBeLessThanOrEqual(TEXT_ROLES.hook.cap[1] + 2)
      expect(fit.lines).toBeLessThanOrEqual(TEXT_ROLES.hook.maxLines)
    }
  })

  it('never splits a word and balances the lines (no orphan word)', () => {
    const text = 'the summer we stopped planning everything'
    const fit = fitText(text, base, TEXT_ROLES.hook)
    const b = textBlock(text, { ...base, fontSize: fit.fontSize, maxWidth: fit.maxWidth })
    expect(b.lines.join(' ').split(/\s+/)).toEqual(text.split(/\s+/))
    // More than one line, and no orphan: the shortest line is at least ~half the longest.
    expect(b.lines.length).toBeGreaterThan(1)
    const lens = b.lines.map((l) => l.length)
    expect(Math.min(...lens) / Math.max(...lens)).toBeGreaterThan(0.45)
    // Fits the safe width.
    expect(b.width).toBeLessThanOrEqual(SAFE_ZONE.right - SAFE_ZONE.left + 1)
  })

  it('a long line steps down in size before it wraps past the role', () => {
    const short = fitText('wait', base, TEXT_ROLES.line)
    const long = fitText('this is a much longer kicker line than usual', base, TEXT_ROLES.line)
    expect(long.fontSize).toBeLessThanOrEqual(short.fontSize)
  })

  it('places text in the safe zone, off the subject', () => {
    const face: Rect = { x0: 250, x1: 830, y0: 380, y1: 900 }
    const y = chooseTextY(800, 180, [face], 560)
    expect(y - 90).toBeGreaterThanOrEqual(SAFE_ZONE.top)
    expect(y + 90).toBeLessThanOrEqual(SAFE_ZONE.bottom)
    expect(y - 90 >= face.y1 || y + 90 <= face.y0).toBe(true)
    // Nothing to avoid: the preferred height.
    expect(chooseTextY(800, 180, [], 700)).toBe(700)
    // Never below the caption / username block or above the top bar.
    expect(chooseTextY(800, 180, [], 1900) + 90).toBeLessThanOrEqual(SAFE_ZONE.bottom)
    expect(chooseTextY(800, 180, [], 0) - 90).toBeGreaterThanOrEqual(SAFE_ZONE.top)
  })
})

/* ------------------------------------------------------------------ whole edits */

/** Photos with subjects in different places, plus a 128 BPM song that gets loud. */
const reel = () => {
  const p: Project = createProject({ name: 'T', id: 'p_frame', now: '2026-01-01T00:00:00Z' })
  const subjects: AssetSubject[] = [
    subject({ x: 0.55, y: 0.15, w: 0.3, h: 0.4, fx: 0.7, fy: 0.3 }),
    subject({ x: 0.1, y: 0.45, w: 0.35, h: 0.4, fx: 0.28, fy: 0.62, source: 'saliency' }),
    subject({ x: 0.35, y: 0.25, w: 0.3, h: 0.45, fx: 0.5, fy: 0.45 }),
    subject({ x: 0.6, y: 0.5, w: 0.3, h: 0.35, fx: 0.75, fy: 0.68, source: 'saliency' }),
    subject({ x: 0.2, y: 0.2, w: 0.25, h: 0.3, fx: 0.32, fy: 0.35 }),
    subject({ x: 0.4, y: 0.55, w: 0.25, h: 0.3, fx: 0.52, fy: 0.7 }),
  ]
  const photos = subjects.map((s, i) =>
    asset({
      kind: 'image',
      width: i % 2 ? 4032 : 3024,
      height: i % 2 ? 3024 : 4032,
      subject: s,
    }),
  )
  const song = asset({ kind: 'audio', duration: 60 * SEC, hasVideo: false })
  const assets: Record<string, Asset> = { [song.id]: song }
  for (const a of photos) assets[a.id] = a
  const beat = 468_750
  const beats = Array.from({ length: 120 }, (_, i) => i * beat)
  const music = insertAudioClip(p, { asset: song, at: 0, role: 'music' })
  return { p, photos, assets, beats, music, song }
}

const planFor = (r: ReturnType<typeof reel>, style: EditStyleId, seed: number): AutoEditPlan => ({
  moments: r.photos.map((a, i) => ({
    assetId: a.id,
    start: 0,
    end: 2 * SEC,
    role: i === 0 ? 'hook' : 'value',
    score: [0.7, 0.8, 1, 0.6, 0.9, 0.5][i]!,
  })),
  music: {
    clipId: r.music.id,
    in: 0,
    beats: r.beats,
    downbeats: r.beats.filter((_, i) => i % 4 === 0),
  },
  hookText: { text: 'the summer we stopped planning', style: { fontFamily: 'Montserrat' } },
  creative: {
    style,
    seed,
    target: 15 * SEC,
    energy: r.beats.map((b) => (b < 8 * SEC ? 0.3 : 0.9)),
    lines: ['no alarms', 'just us'],
    effects: { flash: 'fx/flash', shake: 'fx/shake', glow: 'fx/glow' },
  },
})

const build = (style: EditStyleId, seed = 1, hookStyle?: Partial<TextStyle>) => {
  const r = reel()
  const plan = { ...planFor(r, style, seed), look: true }
  if (hookStyle) plan.hookText = { ...plan.hookText!, style: hookStyle }
  const stats = assembleAutoEdit(r.p, plan, r.assets)
  return { ...r, stats }
}

const inter = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))

describe('Auto edit text on real photos', () => {
  it('keeps every text inside the safe zone and mostly off the subject', () => {
    for (const style of EDIT_STYLE_IDS)
      for (const seed of [1, 2, 3]) {
        const r = build(style, seed)
        expect(validateProject(r.p, r.assets), `${style}/${seed}`).toEqual([])
        for (const s of textSpans(r.p)) {
          const c = s.clip as TextClip
          const box = textRect(c.text, c.style, c.transform.x.value, c.transform.y.value)
          const tag = `${style}/${seed} "${c.text}"`
          expect(box.x0, `text ${tag}`).toBeGreaterThanOrEqual(SAFE_ZONE.left - 1)
          expect(box.x1, `text ${tag}`).toBeLessThanOrEqual(SAFE_ZONE.right + 1)
          expect(box.y0, `text ${tag}`).toBeGreaterThanOrEqual(SAFE_ZONE.top - 1)
          expect(box.y1, `text ${tag}`).toBeLessThanOrEqual(SAFE_ZONE.bottom + 1)
          // At most a fifth of the text block covers the subject (sampled over its time).
          const subj = subjectRects(r.p, r.assets, s.start, s.end)
          const area = (box.x1 - box.x0) * (box.y1 - box.y0)
          const covered = subj.length
            ? subj.reduce((n, q) => n + inter(box, q), 0) / subj.length / area
            : 0
          expect(covered, `text ${tag}`).toBeLessThan(0.2)
        }
      }
  })

  it('frames every photo on its subject (the subject is on screen for the whole shot)', () => {
    for (const style of EDIT_STYLE_IDS) {
      const r = build(style, 4)
      for (const e of mainTrackLayout(r.p)) {
        const a = r.assets[e.clip.assetId]!
        const f = subjectFocus(a.subject)!
        const { w, h } = coverSize(a.width, a.height)
        const c = e.clip as MediaClip
        for (let i = 0; i <= 8; i++) {
          const t = (c.duration * i) / 8
          const s = at(c.transform.scale, t)
          const x = at(c.transform.x, t)
          const y = at(c.transform.y, t)
          const sx = x + (f.x - 0.5) * w * s
          const sy = y + (f.y - 0.5) * h * s
          expect(sx, `${style} subject x`).toBeGreaterThan(0)
          expect(sx, `${style} subject x`).toBeLessThan(W)
          expect(sy, `${style} subject y`).toBeGreaterThan(0)
          expect(sy, `${style} subject y`).toBeLessThan(H)
          expect(x - (w * s) / 2).toBeLessThanOrEqual(0.5)
          expect(x + (w * s) / 2).toBeGreaterThanOrEqual(W - 0.5)
        }
      }
    }
  })
})

describe('edit styles are clearly different', () => {
  it('hype brings the photos back in a faster round; calmer styles show each once', () => {
    const shown = (style: EditStyleId) => {
      const r = build(style, 2)
      return mainTrackLayout(r.p).map((e) => (e.clip as MediaClip).assetId)
    }
    const ids = [...new Set(shown('hype'))]
    expect(shown('hype').length).toBeGreaterThan(ids.length)
    // Never the same photo twice in a row.
    expect(shown('hype').some((a, i, all) => a === all[i + 1])).toBe(false)
    expect(new Set(shown('aesthetic')).size).toBe(shown('aesthetic').length)
  })

  const profile = (style: EditStyleId) => {
    let shots = 0
    let duration = 0
    let transitions = 0
    const types = new Set<string>()
    const moves = new Set<string>()
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const r = build(style, seed)
      const rep = varietyReport(r.p)
      shots += rep.shots
      duration += rep.duration
      transitions += rep.transitions
      for (const m of rep.moves) moves.add(m)
      for (const c of mainTrack(r.p).clips as MediaClip[])
        if (c.transitionIn) types.add(c.transitionIn.type)
    }
    const r = build(style, 1)
    const hook = textSpans(r.p).find((s) => s.start === 0)!.clip as TextClip
    const clip = mainTrack(r.p).clips[0] as MediaClip
    return {
      meanShot: duration / shots,
      transitions,
      types,
      moves,
      hook: hook.style,
      grade: clip.adjustments,
    }
  }
  const all = Object.fromEntries(EDIT_STYLE_IDS.map((s) => [s, profile(s)])) as Record<
    EditStyleId,
    ReturnType<typeof profile>
  >

  it('offers the market presets, each with a one-line description', () => {
    for (const id of ['hype', 'beatdrop', 'travel', 'vlog', 'aesthetic', 'retro', 'minimal'])
      expect(EDIT_STYLE_IDS).toContain(id)
    for (const id of EDIT_STYLE_IDS) {
      const s = EDIT_STYLES[id]
      expect(s.id).toBe(id)
      expect(s.blurb.length).toBeGreaterThan(20)
      expect(s.blurb.length).toBeLessThan(80)
    }
    expect(new Set(EDIT_STYLE_IDS.map((id) => EDIT_STYLES[id].label)).size).toBe(
      EDIT_STYLE_IDS.length,
    )
  })

  it('no two styles share the same recipe', () => {
    const recipe = (id: EditStyleId) => {
      const s = editStyle(id)
      return JSON.stringify([s.beats, s.transitions.types, s.motion, s.text, s.grade])
    }
    expect(new Set(EDIT_STYLE_IDS.map(recipe)).size).toBe(EDIT_STYLE_IDS.length)
  })

  it('pacing: hype is the fastest, then energetic; cinematic and aesthetic hold longest', () => {
    expect(all.hype.meanShot).toBeLessThan(all.energetic.meanShot)
    expect(all.energetic.meanShot).toBeLessThan(all.cinematic.meanShot)
    expect(all.hype.meanShot).toBeLessThan(all.vlog.meanShot)
    for (const calm of ['cinematic', 'aesthetic', 'minimal'] as const)
      expect(all.hype.meanShot * 2).toBeLessThan(all[calm].meanShot)
  })

  it('transitions: minimal is all hard cuts; each palette stays in its family', () => {
    expect(all.minimal.transitions).toBe(0)
    const soft = ['fade', 'fadeblack', 'fadewhite', 'dissolve', 'hblur', 'smoothup', 'smoothleft']
    for (const id of ['aesthetic', 'retro', 'cinematic', 'chill'] as const)
      for (const t of all[id].types) expect(soft, `${id}: ${t}`).toContain(t)
    for (const id of ['hype', 'beatdrop'] as const)
      for (const t of all[id].types) expect(soft, `${id}: ${t}`).not.toContain(t)
  })

  it('motion: minimal only zooms gently; travel pans', () => {
    for (const m of all.minimal.moves) expect(['in', 'out']).toContain(m)
    expect([...all.travel.moves].some((m) => m === 'left' || m === 'right')).toBe(true)
  })

  it('text and grade carry the style', () => {
    expect(all.vlog.hook.backgroundColor).toBeDefined()
    // Styles with their own typography set it on the photo, even over a boxed pack preset.
    for (const id of ['aesthetic', 'minimal', 'travel', 'retro'] as const) {
      const boxed = build(id, 1, { color: '#111111', backgroundColor: '#FFFFFF' })
      const hook = textSpans(boxed.p).find((s) => s.start === 0)!.clip as TextClip
      expect(hook.style.backgroundColor, `${id} box`).toBeUndefined()
      expect(contrastRatio(hook.style.color, '#000000'), `${id} light`).toBeGreaterThan(7)
    }
    expect(all.hype.hook.fontFamily).toBe('Anton')
    expect(all.hype.hook.uppercase).toBe(true)
    expect(all.aesthetic.hook.italic).toBe(true)
    expect(all.aesthetic.hook.strokeColor).toBe('#000000')
    expect(all.aesthetic.hook.strokeWidth).toBeGreaterThan(0)
    expect(all.minimal.hook.fontSize).toBeLessThan(all.hype.hook.fontSize)
    expect(all.retro.grade.grain).toBeGreaterThan(0)
    expect(all.retro.grade.temperature).toBeGreaterThan(0)
    expect(all.aesthetic.grade.contrast).toBeLessThan(0)
    expect(all.hype.grade.contrast).toBeGreaterThan(all.minimal.grade.contrast)
    // Every style's hook is readable on a photo (outline, shadow or a box).
    for (const id of EDIT_STYLE_IDS) {
      const s = all[id].hook
      const readable = (s.strokeWidth ?? 0) > 0 || (s.shadowBlur ?? 0) > 0 || !!s.backgroundColor
      expect(readable, `${id} hook readable`).toBe(true)
    }
  })

  it('kicker and ending lines read on a phone: >= 70 % of the hook, never tiny', () => {
    for (const id of EDIT_STYLE_IDS)
      for (const seed of [1, 2]) {
        const texts = textSpans(build(id, seed).p).map((x) => x.clip as TextClip)
        const cap = (c: TextClip) =>
          capHeight({ fontFamily: c.style.fontFamily, fontSize: c.style.fontSize })
        const hook = texts.find((c) => c.name?.endsWith('hook'))!
        for (const c of texts.filter((x) => x !== hook)) {
          expect(cap(c), `${id}/${seed} "${c.text}"`).toBeGreaterThanOrEqual(43)
          expect(cap(c), `${id}/${seed} "${c.text}" vs hook`).toBeGreaterThanOrEqual(
            cap(hook) * 0.7 - 2,
          )
        }
      }
  })

  it('grades stay clean and no transition dips to a blank white frame', () => {
    for (const id of EDIT_STYLE_IDS) {
      const s = editStyle(id)
      expect(s.transitions.types, `${id} types`).not.toContain('fadewhite')
      expect(s.grade.sharpen ?? 0, `${id} sharpen`).toBeLessThanOrEqual(10)
      expect(s.grade.contrast ?? 0, `${id} contrast`).toBeLessThanOrEqual(12)
      expect(s.grade.saturation ?? 0, `${id} saturation`).toBeLessThanOrEqual(6)
    }
  })

  it('keeps white dips out of Aesthetic even when a trending pack recommends one', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const r = reel()
      const plan = planFor(r, 'aesthetic', seed)
      plan.transition = { type: 'fadewhite', duration: 400_000, every: 1 }
      const stats = assembleAutoEdit(r.p, plan, r.assets)
      expect(stats.transitions).toBeGreaterThan(0)
      for (const { clip } of mainTrackLayout(r.p))
        expect(clip.transitionIn?.type, `seed ${seed}`).not.toBe('fadewhite')
    }
  })

  it('fades secondary lines without inheriting the hook’s scale animations', () => {
    const r = reel()
    const plan = planFor(r, 'hype', 1)
    const animationIn = { ref: 'trending-2026-11/slam', duration: 400_000 }
    const animationOut = { ref: 'trending-2026-11/zoom-blast-out', duration: 300_000 }
    plan.hookText = { ...plan.hookText!, animationIn, animationOut }
    assembleAutoEdit(r.p, plan, r.assets)
    const texts = textSpans(r.p).map((span) => span.clip)
    expect(texts.length).toBeGreaterThan(1)
    expect(texts[0]).toMatchObject({ animationIn, animationOut })
    for (const clip of texts.slice(1)) {
      expect(clip.animationIn).toEqual({ ref: 'essentials/fade-in', duration: 160_000 })
      expect(clip.animationOut).toEqual({ ref: 'essentials/fade-out', duration: 160_000 })
    }
  })

  it('"Try another" (a new seed) gives a different edit in the same style', () => {
    for (const id of EDIT_STYLE_IDS) {
      const sig = (seed: number) => {
        const r = build(id, seed)
        return JSON.stringify(
          (mainTrack(r.p).clips as MediaClip[]).map((c) => [
            c.assetId,
            c.duration,
            c.transitionIn?.type,
            c.transform.scale.keyframes.map((k) => k.value),
            c.transform.x.keyframes.map((k) => k.value),
          ]),
        )
      }
      expect(new Set([1, 2, 3].map(sig)).size, `${id} seeds`).toBeGreaterThan(1)
    }
  })
})
