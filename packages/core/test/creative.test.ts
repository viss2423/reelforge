/**
 * Creative Auto edit: rhythm on the music, photo motion, sparse transitions, text that never
 * overlaps, music that ends with the picture, and determinism per seed. The fixture mirrors
 * a real project that came out "very standard": 4 photos at 2 s each, all zoomIn, two hook
 * texts on screen at once and a 9.97 s music bed over an 8 s picture.
 */
import { describe, expect, it } from 'vitest'
import { isUntouched } from '../src/director.ts'
import {
  EDIT_STYLE_IDS,
  assembleAutoEdit,
  beatEnergy,
  contrastRatio,
  coverSize,
  insertAudioClip,
  insertMediaClip,
  insertTextClip,
  mainTrack,
  mainTrackLayout,
  musicGrid,
  editStyle,
  photoMotion,
  placeHookText,
  planShots,
  readableTextStyle,
  seededRng,
  textOverlaps,
  textSpans,
  validateProject,
  varietyReport,
  type Asset,
  type AutoEditPlan,
  type EditStyleId,
  type MediaClip,
  type Project,
  type TextClip,
} from '../src/index.ts'
import { asset, captionStyle, project, words } from './helpers.ts'

const SEC = 1_000_000
const BEAT = 370_000 // ~162 BPM, as in the user's track

/** The user's project after the first Auto edit (the evidence). */
const evidence = () => {
  const p = project()
  const photos = [
    asset({ kind: 'image', width: 3024, height: 4032 }),
    asset({ kind: 'image', width: 4032, height: 3024 }),
    asset({ kind: 'image', width: 1080, height: 1920 }),
    asset({ kind: 'image', width: 3000, height: 4500 }),
  ]
  const song = asset({
    kind: 'audio',
    duration: 60 * SEC,
    hasVideo: false,
    width: undefined,
    height: undefined,
  })
  const assets: Record<string, Asset> = { [song.id]: song }
  for (const a of photos) assets[a.id] = a
  const main = mainTrack(p)
  for (const a of photos) {
    const c = insertMediaClip(p, { trackId: main.id, asset: a, duration: 2 * SEC })
    c.autoMotion = 'zoomIn'
    c.filter = { ref: 'trending-2026-11/warm-400-film', intensity: 0.7 }
  }
  // Two hooks an earlier Auto edit left on top of each other.
  for (const [duration, text] of [
    [1_500_000, 'quiet luxury edit'],
    [3 * SEC, 'watch till the end'],
  ] as const)
    insertTextClip(p, { at: 0, duration, text }).name = 'Auto edit · hook'
  const music = insertAudioClip(p, { asset: song, at: 0, role: 'music' })
  music.in = 21_800_000
  music.duration = 9_967_800
  // Beats from 0 in the song's own time; bars every 4 beats; louder after the first 8 bars.
  const beats = Array.from({ length: 150 }, (_, i) => i * BEAT)
  const downbeats = beats.filter((_, i) => i % 4 === 0)
  const energy = beats.map((b) => (b < 21_800_000 + 8 * 4 * BEAT ? 0.3 : 0.9))
  return { p, assets, photos, song, music, beats, downbeats, energy }
}

const plan = (
  e: ReturnType<typeof evidence>,
  style: EditStyleId,
  seed: number,
  extra: Partial<AutoEditPlan> = {},
): AutoEditPlan => ({
  moments: e.photos.map((a, i) => ({
    assetId: a.id,
    start: 0,
    end: 2 * SEC,
    role: i === 0 ? 'hook' : 'value',
    score: [0.8, 0.9, 1, 0.7][i]!,
  })),
  filter: { ref: 'trending-2026-11/warm-400-film', intensity: 0.7 },
  music: {
    clipId: e.music.id,
    in: e.music.in,
    beats: e.beats,
    downbeats: e.downbeats,
  },
  hookText: {
    text: 'quiet luxury edit',
    style: { color: '#FFFFFF', strokeWidth: 0, shadowColor: '#00000000' },
  },
  creative: {
    style,
    seed,
    target: 15 * SEC,
    energy: e.energy,
    lines: ['soft mornings', 'slow city'],
    ...(style === 'natural' ? { ending: 'the long way home' } : {}),
    effects: { flash: 'fx/flash', shake: 'fx/shake', glow: 'fx/glow' },
  },
  ...extra,
})

const run = (style: EditStyleId, seed: number, extra: Partial<AutoEditPlan> = {}) => {
  const e = evidence()
  const stats = assembleAutoEdit(e.p, plan(e, style, seed, extra), e.assets)
  return { ...e, stats }
}

/** Timeline beats of the evidence music (it starts at source 21.8 s). */
const timelineBeats = (e: ReturnType<typeof evidence>): number[] =>
  e.beats.map((b) => b - e.music.in).filter((t) => t > 0)
const timelineBars = (e: ReturnType<typeof evidence>): number[] =>
  e.downbeats.map((b) => b - e.music.in).filter((t) => t >= 0)

const mains = (p: Project) => mainTrack(p).clips as MediaClip[]
const music = (p: Project) =>
  p.tracks.flatMap((t) => t.clips).filter((c) => c.type === 'audio' && c.role === 'music')

/** Structure without ids (for determinism checks). */
const shape = (p: Project, photos: readonly Asset[]) => ({
  main: mains(p).map((c) => ({
    photo: photos.findIndex((a) => a.id === c.assetId),
    d: c.duration,
    t: c.transitionIn?.type ?? null,
    s: c.transform.scale.keyframes.map((k) => [k.t, k.value]),
    x: c.transform.x.keyframes.map((k) => k.value),
    fx: c.effects.map((f) => f.ref),
  })),
  texts: textSpans(p).map((s) => [s.clip.text, s.start, s.end]),
  music: music(p).map((c) => [c.start, c.duration]),
})

describe('creative Auto edit on the evidence project (4 photos + music)', () => {
  it('cuts on the beat, varies shot lengths and ends on a phrase with the music', () => {
    const r = run('energetic', 7)
    const report = varietyReport(r.p, { beats: timelineBeats(r) })
    expect(report.onBeat).toBe(1)
    expect(report.distinctLengths).toBeGreaterThan(1)
    expect(report.lengthVariation).toBeGreaterThan(0.1)
    // Ends on a bar (a phrase when one is in reach) and the music ends exactly there.
    const end = mainTrackLayout(r.p).at(-1)!.end
    expect(['phrase', 'bar']).toContain(r.stats.ending)
    expect(timelineBars(r).some((b) => Math.abs(b - end) <= 1)).toBe(true)
    expect(report.musicEndsWithPicture).toBe(true)
    expect(music(r.p)[0]!.duration).toBe(end)
    expect(validateProject(r.p, r.assets)).toEqual([])
  })

  it('never lets the music run past the picture, for every style and seed', () => {
    for (const style of EDIT_STYLE_IDS)
      for (let seed = 0; seed < 12; seed++) {
        const r = run(style, seed)
        const rep = varietyReport(r.p)
        expect(rep.musicEndsWithPicture, `${style}/${seed}`).toBe(true)
        expect(r.stats.duration).toBe(mainTrackLayout(r.p).at(-1)!.end)
        expect(validateProject(r.p, r.assets), `${style}/${seed}`).toEqual([])
      }
  })

  it('keeps Natural quiet, with no automatic tag line, repeated photos or drop punches', () => {
    for (let seed = 0; seed < 12; seed++) {
      const e = evidence()
      // Here they are the creator's own.
      for (const s of textSpans(e.p)) delete s.clip.name
      const input = plan(e, 'natural', seed)
      delete input.hookText
      delete input.filter
      delete input.creative!.ending
      delete input.creative!.lines
      input.transition = { type: 'whip', duration: 300000 }
      assembleAutoEdit(e.p, input, e.assets)
      const clips = mains(e.p)
      expect(clips.map((c) => c.assetId)).toEqual(e.photos.map((a) => a.id))
      expect(
        textSpans(e.p)
          .map((s) => s.clip.text)
          .sort(),
      ).toEqual(['quiet luxury edit', 'watch till the end'])
      for (const clip of clips) {
        expect(clip.effects).toHaveLength(0)
        expect(clip.filter?.ref).toBe('trending-2026-11/warm-400-film')
        // Slow: never closer than a look at the subject.
        expect(clip.transform.scale.keyframes.every((k) => k.value <= 1.4)).toBe(true)
        expect(clip.transitionIn?.type ?? 'cut').toMatch(/^(cut|fade)$/)
      }
    }
  })
  it('holds an off-centre subject at the same screen position during a Natural push', () => {
    const motion = photoMotion({
      move: 'in',
      width: 1920,
      height: 1080,
      focus: { x: 0.72, y: 0.5 },
      lockFocus: true,
      duration: 3000000,
      zoom: 0.05,
      travel: 0,
      easing: 'linear',
    })
    const { w } = coverSize(1920, 1080)
    for (const [i, x] of motion.x.entries())
      expect(Math.abs(x.value + 0.22 * w * motion.scale[i]!.value - 540)).toBeLessThan(1)
  })
  it('varies camera moves without repeating the same move twice in a row', () => {
    for (const style of EDIT_STYLE_IDS)
      for (let seed = 0; seed < 12; seed++) {
        const r = run(style, seed)
        const shown = mains(r.p).map(({ transform: t }) =>
          [t.scale, t.x, t.y]
            .flatMap((a) => a.keyframes.map((k) => Math.round(k.value * 50)))
            .join(),
        )
        const same = shown.filter((x, i) => i > 0 && x === shown[i - 1])
        expect(same, `${style}/${seed}`).toEqual([])
        // Photos move with keyframes, not the uniform autoMotion.
        for (const c of mains(r.p)) expect(c.autoMotion).toBe('none')
      }
  })

  it('covers the canvas in every frame, or has a colour of its own behind it', () => {
    for (let seed = 0; seed < 8; seed++)
      for (const style of EDIT_STYLE_IDS) {
        const r = run(style, seed)
        for (const c of mains(r.p)) {
          if (c.backdrop) continue
          const a = r.assets[c.assetId]!
          const { w, h } = coverSize(a.width, a.height)
          const at = (k: MediaClip['transform']['x'], t: number) => {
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
          // Linear samples are exact for linear tracks and a fair check for eased ones (all
          // tracks of one move share the easing).
          for (let i = 0; i <= 20; i++) {
            const t = (c.duration * i) / 20
            const s = at(c.transform.scale, t)
            const x = at(c.transform.x, t)
            const y = at(c.transform.y, t)
            expect(x - (w * s) / 2).toBeLessThanOrEqual(0.5)
            expect(x + (w * s) / 2).toBeGreaterThanOrEqual(1079.5)
            expect(y - (h * s) / 2).toBeLessThanOrEqual(0.5)
            expect(y + (h * s) / 2).toBeGreaterThanOrEqual(1919.5)
          }
        }
      }
  })

  it('uses few, purposeful transitions: never on the hook cut, never on every clip', () => {
    for (const style of EDIT_STYLE_IDS)
      for (let seed = 0; seed < 12; seed++) {
        const r = run(style, seed)
        const rep = varietyReport(r.p)
        const clips = mains(r.p)
        expect(clips[1]?.transitionIn).toBeUndefined()
        expect(rep.transitions).toBeLessThanOrEqual(editStyle(style).transitions.max)
        expect(clips.length <= 2 || rep.transitionRatio < 0.5).toBe(true)
        // Transition midpoints still land on the beat.
        expect(varietyReport(r.p, { beats: timelineBeats(r) }).onBeat).toBe(1)
      }
  })

  it('shows one text at a time: hook, kicker lines and the ending never overlap', () => {
    for (const style of EDIT_STYLE_IDS)
      for (let seed = 0; seed < 12; seed++) {
        const r = run(style, seed)
        expect(textOverlaps(r.p), `${style}/${seed}`).toEqual([])
        const texts = textSpans(r.p)
        const atZero = texts.filter((s) => s.start === 0)
        expect(atZero.map((s) => s.clip.text)).toEqual(['quiet luxury edit'])
        // The old second hook ("watch till the end") is gone, not stacked.
        expect(texts.some((s) => s.clip.text === 'watch till the end')).toBe(false)
        // One text track is enough.
        expect(new Set(texts.map((s) => s.track.id)).size).toBe(1)
        expect(r.stats.lines).toBeGreaterThan(0)
        const end = mainTrackLayout(r.p).at(-1)!.end
        for (const s of texts) expect(s.end).toBeLessThanOrEqual(end)
      }
  })

  it('makes hook text readable (white text without outline gets one)', () => {
    const r = run('cinematic', 3)
    const hook = textSpans(r.p)[0]!.clip
    expect(hook.style.strokeWidth).toBeGreaterThan(0)
    expect(contrastRatio(hook.style.color, hook.style.strokeColor)).toBeGreaterThan(4.5)
  })

  it('hits the drop (energetic) and glows the hero (chill), tastefully', () => {
    const energetic = run('energetic', 1)
    const fx = mains(energetic.p).flatMap((c) => c.effects.map((f) => f.ref))
    expect(fx.filter((f) => f === 'fx/flash').length).toBeLessThanOrEqual(1)
    const chill = run('chill', 1)
    const glows = mains(chill.p).flatMap((c) => c.effects.map((f) => f.ref))
    expect(glows.filter((f) => f === 'fx/glow').length).toBeLessThanOrEqual(1)
    expect(glows).not.toContain('fx/flash')
    // One grade for the whole reel.
    for (const r of [energetic, chill])
      expect(new Set(mains(r.p).map((c) => c.filter?.ref)).size).toBe(1)
  })

  it('is deterministic per seed and varied across seeds', () => {
    for (const style of EDIT_STYLE_IDS) {
      const of = (seed: number) => {
        const r = run(style, seed)
        return shape(r.p, r.photos)
      }
      expect(of(42)).toEqual(of(42))
      const shapes = new Set([1, 2, 3, 4, 5, 6].map((s) => JSON.stringify(of(s))))
      expect(shapes.size).toBeGreaterThan(1)
    }
  })

  it('styles differ: energetic cuts faster than cinematic', () => {
    const mean = (style: EditStyleId) => {
      let total = 0
      let n = 0
      for (let s = 0; s < 6; s++) {
        const rep = varietyReport(run(style, s).p)
        total += rep.duration
        n += rep.shots
      }
      return total / n
    }
    expect(mean('energetic')).toBeLessThan(mean('cinematic'))
  })

  it('works without music on a virtual grid at the style tempo', () => {
    const e = evidence()
    const pl = plan(e, 'chill', 5)
    delete pl.music
    e.p.tracks = e.p.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.type !== 'audio') }))
    const stats = assembleAutoEdit(e.p, pl, e.assets)
    expect(stats.beatSynced).toBe(false)
    expect(stats.duration).toBeGreaterThan(4 * SEC)
    expect(textOverlaps(e.p)).toEqual([])
    expect(validateProject(e.p, e.assets)).toEqual([])
  })

  it('a re-run replaces its own texts instead of stacking them', () => {
    const e = evidence()
    assembleAutoEdit(e.p, plan(e, 'energetic', 1), e.assets)
    const first = textSpans(e.p).length
    assembleAutoEdit(e.p, plan(e, 'energetic', 2, {}), e.assets)
    expect(textSpans(e.p).length).toBeLessThanOrEqual(first + 1)
    expect(textOverlaps(e.p)).toEqual([])
  })
})

describe('text placement (shared helper)', () => {
  it('replaces an existing hook instead of stacking a second one (evidence bug)', () => {
    const p = project()
    insertTextClip(p, { at: 0, duration: 1_500_000, text: 'quiet luxury edit' })
    placeHookText(p, { at: 0, duration: 3 * SEC, text: 'watch till the end' })
    const texts = textSpans(p)
    expect(texts.map((s) => [s.clip.text, s.start, s.end])).toEqual([
      ['watch till the end', 0, 3 * SEC],
    ])
    expect(p.tracks.filter((t) => t.kind === 'text' && t.clips.length).length).toBe(1)
  })

  it('cuts the hook short before a later text, or pushes a text that starts too soon', () => {
    const p = project()
    insertTextClip(p, { at: 2 * SEC, duration: 2 * SEC, text: 'later' })
    const hook = placeHookText(p, { at: 0, duration: 3 * SEC, text: 'hook' })
    expect(hook.duration).toBe(2 * SEC)
    expect(textOverlaps(p)).toEqual([])
    const q = project()
    insertTextClip(q, { at: 800_000, duration: 3 * SEC, text: 'soon' })
    placeHookText(q, { at: 0, duration: 2 * SEC, text: 'hook' })
    expect(textOverlaps(q)).toEqual([])
    expect(textSpans(q).find((s) => s.clip.text === 'soon')?.start).toBe(2 * SEC)
  })

  it('readable styles: light text gets an outline, dark text a light box', () => {
    const light = readableTextStyle({ color: '#FFFFFF', strokeWidth: 0, shadowColor: '#00000000' })
    expect(light.strokeWidth).toBeGreaterThan(0)
    const dark = readableTextStyle({ color: '#111111', strokeWidth: 0, shadowColor: '#00000000' })
    expect(dark.backgroundColor).toBeDefined()
    const boxed = readableTextStyle({ color: '#EEEEEE', backgroundColor: '#FFFFFFF2' })
    expect(boxed.color).toBe('#111111')
  })
})

describe('rhythm and motion building blocks', () => {
  it('beat energy follows the waveform loudness', () => {
    const bucket = 10_000
    const peaks: number[] = []
    for (let k = 0; k < 400; k++) {
      const amp = k < 200 ? 10 : 100
      peaks.push(-amp, amp)
    }
    const beats = Array.from({ length: 8 }, (_, i) => i * 500_000)
    const e = beatEnergy(peaks, bucket, beats)
    expect(e[0]).toBeLessThan(0.2)
    expect(e[7]).toBeGreaterThan(0.8)
  })

  it('plans short shots in loud sections and long ones in quiet sections', () => {
    const style = editStyle('energetic')
    const beats = Array.from({ length: 200 }, (_, i) => (i + 1) * 500_000)
    const energy = beats.map((_, i) => (i < 40 ? 0.1 : 0.95))
    const g = musicGrid({ beats, energy, length: 60 * SEC }, style)
    const plan = planShots(
      Array.from({ length: 14 }, () => ({})),
      g,
      style,
      seededRng(1),
      { target: 60 * SEC },
    )
    const quiet = plan.shots.filter((s) => s.end <= 20 * SEC && s.index > 0)
    const loud = plan.shots.filter((s) => s.start >= 20 * SEC)
    const avg = (xs: typeof plan.shots) =>
      xs.reduce((a, s) => a + s.end - s.start, 0) / Math.max(1, xs.length)
    expect(quiet.length).toBeGreaterThan(0)
    expect(loud.length).toBeGreaterThan(0)
    expect(avg(loud)).toBeLessThan(avg(quiet))
    for (const s of plan.shots) expect(g.times).toContain(s.end)
  })

  it('pans a landscape photo toward its subject', () => {
    const m = photoMotion({
      move: 'right',
      duration: 2 * SEC,
      width: 4000,
      height: 3000,
      focus: { x: 0.8, y: 0.5 },
      zoom: 0.1,
      travel: 200,
      easing: 'linear',
    })
    // The subject (right side) ends nearer the centre: the photo slid left.
    expect(m.x.at(-1)!.value).toBeLessThan(m.x[0]!.value)
    expect(m.x.at(-1)!.value).toBeLessThan(540)
  })
})

it('recognises an assembled cut without text, music, effects or transitions after saving', () => {
  const p = project()
  const a = asset()
  const b = asset()
  const assets = { [a.id]: a, [b.id]: b }
  for (const source of [a, b])
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: source, duration: 2 * SEC })
  expect(isUntouched(p)).toBe(true)
  assembleAutoEdit(
    p,
    {
      moments: [a, b].map((source) => ({ assetId: source.id, start: 0, end: 2 * SEC })),
      creative: { style: 'natural', seed: 5, target: 4 * SEC },
    },
    assets,
  )
  for (const c of mains(p)) {
    for (const k of ['x', 'y', 'scale'] as const) c.transform[k].keyframes = []
    c.transform.scale.value = 1
    delete c.backdrop
  }
  expect(isUntouched(structuredClone(p))).toBe(false)
  expect(mains(p).every((c) => !c.transitionIn && !c.effects.length && !c.filter)).toBe(true)
  expect(validateProject(p, assets)).toEqual([])
})

describe('legacy paths keep the invariants', () => {
  it('a re-assembly without music still trims the music bed to the picture (chat "make it 7 s")', () => {
    const e = evidence()
    assembleAutoEdit(
      e.p,
      { moments: e.photos.slice(0, 3).map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })) },
      e.assets,
    )
    const end = mainTrackLayout(e.p).at(-1)!.end
    expect(end).toBe(6 * SEC)
    expect(music(e.p)[0]!.duration).toBe(end)
    expect(varietyReport(e.p).musicEndsWithPicture).toBe(true)
  })

  it.each(['story', 'natural'] as const)('talking shots end on a word with %s', (style) => {
    const p = project()
    const a = asset()
    const b = asset()
    const song = asset({ kind: 'audio', duration: 60 * SEC, hasVideo: false })
    const assets = { [a.id]: a, [b.id]: b, [song.id]: song }
    const beats = Array.from({ length: 100 }, (_, i) => i * 500_000)
    const stats = assembleAutoEdit(
      p,
      {
        moments: [
          { assetId: a.id, start: 0, end: 3_300_000 },
          { assetId: b.id, start: 0, end: 4_400_000 },
          { assetId: a.id, start: 4 * SEC, end: 7 * SEC },
          { assetId: b.id, start: 5 * SEC, end: 8 * SEC },
        ],
        music: {
          asset: song,
          in: 0,
          beats,
          downbeats: beats.filter((_, i) => i % 4 === 0),
          every: 4,
        },
        captions: {
          transcripts: { [a.id]: words(30), [b.id]: words(30) },
          style: captionStyle(),
          language: 'en',
        },
        hookText: { text: 'Here is the thing' },
        creative: { style, seed: 3, lines: ['never shown with captions'] },
      },
      assets,
    )
    // The music is a bed under it: nobody is cut short for a bar line.
    expect(stats.beatUnit).toBeUndefined()
    const ends = new Set(words(30).map((w) => w.end))
    const cuts = mainTrackLayout(p).flatMap(({ clip }) =>
      clip.type === 'video' ? [clip.in + clip.duration * clip.speed] : [],
    )
    expect(cuts).toHaveLength(4)
    expect(cuts.filter((t) => !ends.has(t))).toEqual([])
    expect(stats.transitions).toBeLessThanOrEqual(style === 'natural' ? 0 : 1)
    expect(textSpans(p).some((s) => s.clip.text === 'never shown with captions')).toBe(false)
    expect(textOverlaps(p)).toEqual([])
    expect(varietyReport(p).musicEndsWithPicture).toBe(true)
    expect(validateProject(p, assets)).toEqual([])
    const hook = textSpans(p).find((s) => s.start === 0)!.clip as TextClip
    expect(hook.text).toBe('Here is the thing')
  })
})
