/**
 * Edits never stack: once a reel is edited (by Auto edit or by earlier chat turns), the
 * next request changes that edit instead of adding a second layer on top of it. Each test
 * runs the ops the way the editor runs them (Auto edit's assembler; a chat turn inside
 * `keepToPicture`) and checks there is one of everything: one hook, one music bed, one
 * motion per shot, one kind of transition, one look.
 */
import { produce } from 'immer'
import { describe, expect, it } from 'vitest'
import {
  AUTO_TEXT_PREFIX,
  applyLook,
  assembleAutoEdit,
  editText,
  insertMediaClip,
  insertMusicClip,
  insertTextClip,
  keepToPicture,
  mainTrack,
  mainTrackLayout,
  musicLevel,
  originOf,
  parseChatRequest,
  putText,
  reelLength,
  removeMotion,
  stepTransitions,
  textOverlaps,
  textSpans,
  validateProject,
  intentToRaw,
  lookIsSet,
  type Asset,
  type AudioClip,
  type AutoEditPlan,
  type EditStyleId,
  type MediaClip,
  type Project,
} from '../src/index.ts'
import { asset, project } from './helpers.ts'

const SEC = 1_000_000
const BEAT = 400_000

const reel = () => {
  const p = project()
  const photos = [
    asset({ kind: 'image', width: 3024, height: 4032 }),
    asset({ kind: 'image', width: 4032, height: 3024 }),
    asset({ kind: 'image', width: 1080, height: 1920 }),
    asset({ kind: 'image', width: 3000, height: 4500 }),
    asset({ kind: 'image', width: 1080, height: 1350 }),
  ]
  const song = asset({ kind: 'audio', duration: 60 * SEC, hasVideo: false })
  const other = asset({ kind: 'audio', duration: 40 * SEC, hasVideo: false })
  const assets: Record<string, Asset> = { [song.id]: song, [other.id]: other }
  for (const a of photos) {
    assets[a.id] = a
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: 2 * SEC })
  }
  const beats = Array.from({ length: 140 }, (_, i) => i * BEAT)
  return { p, assets, photos, song, other, beats }
}
type Reel = ReturnType<typeof reel>

/** One Auto edit plan (the one the editor builds): creative style, music, hook and lines. */
const plan = (r: Reel, style: EditStyleId, seed: number, hook = 'summer in goa'): AutoEditPlan => ({
  moments: r.photos.map((a, i) => ({
    assetId: a.id,
    start: 0,
    end: 2 * SEC,
    role: i === 0 ? 'hook' : 'value',
    score: 0.5 + i / 10,
  })),
  filter: { ref: 'p/warm', intensity: 0.6 },
  music: {
    asset: r.song,
    in: 0,
    beats: r.beats,
    downbeats: r.beats.filter((_, i) => i % 4 === 0),
  },
  hookText: { text: hook },
  creative: {
    style,
    seed,
    target: 10 * SEC,
    lines: ['golden hour', 'no plans'],
    effects: { flash: 'fx/flash', shake: 'fx/shake', glow: 'fx/glow' },
  },
})

/** Auto edit as the editor applies it (one dispatch). */
const autoEdit = (p: Project, r: Reel, style: EditStyleId = 'energetic', seed = 7) => {
  let stats: ReturnType<typeof assembleAutoEdit> | undefined
  const next = produce(p, (d) => {
    stats = assembleAutoEdit(d as Project, plan(r, style, seed), r.assets)
  })
  return { p: next, stats: stats! }
}

/** A chat turn as the editor applies it (one dispatch, kept to the picture). */
const chat = (p: Project, r: Reel, edit: (d: Project) => void): Project =>
  produce(p, (d) => {
    keepToPicture(d as Project, r.assets, () => edit(d as Project))
  })

const mains = (p: Project) => mainTrack(p).clips as MediaClip[]
const music = (p: Project): AudioClip[] =>
  p.tracks
    .flatMap((t) => t.clips)
    .filter((c): c is AudioClip => c.type === 'audio' && c.role === 'music')

/** Ids out: two runs that made the same edit compare equal. */
const strip = (p: Project): unknown =>
  JSON.parse(
    JSON.stringify(p, (k, v: unknown) => (k === 'id' || k === 'run' ? undefined : v)),
  ) as unknown

/** Every way a reel can show two layers of the same thing. */
const layers = (p: Project, assets: Readonly<Record<string, Asset>>): string[] => {
  const out = validateProject(p, assets).map((i) => `${i.code}: ${i.message}`)
  for (const [a, b] of textOverlaps(p)) out.push(`texts “${a.text}” and “${b.text}” overlap`)
  const beds = music(p)
  for (const [i, a] of beds.entries())
    for (const b of beds.slice(i + 1))
      if (a.start < b.start + b.duration && b.start < a.start + a.duration)
        out.push('two music beds play at once')
  const end = reelLength(p)
  for (const c of beds) if (c.start + c.duration > end) out.push('music runs past the picture')
  for (const t of p.tracks)
    if (t.kind !== 'main')
      for (const c of t.clips)
        if ((c.type === 'text' || c.type === 'sticker') && c.start + c.duration > end)
          out.push(`${c.type} runs past the reel`)
  for (const c of mains(p)) {
    const t = c.transform
    const keyed = [t.x, t.y, t.scale].some((a) => a.keyframes.length > 0)
    if (c.type === 'image' && c.autoMotion !== 'none' && keyed)
      out.push(`clip ${c.id} has auto motion on top of keyframed motion`)
    const fx = c.effects.map((e) => `${e.ref}@${e.start}`)
    if (new Set(fx).size !== fx.length) out.push(`clip ${c.id} has a doubled effect`)
  }
  const runs = new Set(
    textSpans(p)
      .map((s) => s.clip)
      .filter((c) => originOf(c) === 'autoedit')
      .map((c) => c.origin?.run ?? 'legacy'),
  )
  if (runs.size > 1) out.push(`texts of ${runs.size} Auto edit runs`)
  return out
}

describe('Auto edit replaces its own earlier run', () => {
  it('a second run with the same seed gives the same edit as one run', () => {
    const r = reel()
    const once = autoEdit(r.p, r)
    const twice = autoEdit(once.p, r)
    expect(layers(twice.p, r.assets)).toEqual([])
    expect(strip(twice.p)).toEqual(strip(once.p))
  })

  it('Try another (a new seed / style) leaves one hook, one bed, one set of lines', () => {
    const r = reel()
    let p = autoEdit(r.p, r, 'energetic', 7).p
    const first = textSpans(p).length
    for (const [style, seed] of [
      ['energetic', 8],
      ['story', 3],
      ['energetic', 9],
    ] as const) {
      const next = autoEdit(p, r, style, seed)
      p = next.p
      expect(layers(p, r.assets)).toEqual([])
      expect(music(p)).toHaveLength(1)
      // Every text on the reel is this run's.
      for (const s of textSpans(p)) expect(s.clip.origin?.run).toBe(next.stats.run)
      expect(textSpans(p).filter((s) => /summer in goa/.test(s.clip.text))).toHaveLength(1)
      // Transitions: exactly the ones this run placed.
      expect(mains(p).filter((c) => c.transitionIn).length).toBe(next.stats.transitions)
    }
    expect(first).toBeGreaterThan(0)
  })

  it('replaces the texts of a project from before origins (named "Auto edit · …")', () => {
    const r = reel()
    const legacy = insertTextClip(r.p, { at: 2 * SEC, duration: SEC, text: 'old kicker' })
    legacy.name = `${AUTO_TEXT_PREFIX} · line`
    const { p } = autoEdit(r.p, r)
    expect(textSpans(p).map((s) => s.clip.text)).not.toContain('old kicker')
  })

  it('keeps the title the creator asked for in the chat, and their texts inside the reel', () => {
    const r = reel()
    let p = autoEdit(r.p, r).p
    p = chat(p, r, (d) => {
      putText(d, { text: 'Goa 2026', at: 'start' }).clip.origin = { by: 'chat' }
    })
    // An end card far past where the next edit ends.
    p = produce(p, (d) => {
      insertTextClip(d, { at: reelLength(d) - SEC, duration: SEC, text: 'follow for more' })
    })
    p = autoEdit(p, r, 'story', 3).p
    expect(layers(p, r.assets)).toEqual([])
    const opening = textSpans(p).filter((s) => s.start < SEC)
    expect(opening.map((s) => s.clip.text)).toEqual(['Goa 2026'])
    expect(textSpans(p).map((s) => s.clip.text)).not.toContain('summer in goa')
  })
})

describe('a chat request after Auto edit changes the edit, never stacks on it', () => {
  it('"make it more energetic": one kind of transition, no motion on motion', () => {
    const r = reel()
    const auto = autoEdit(r.p, r, 'story', 3).p
    const p = chat(auto, r, (d) => applyLook(d, 'energetic', 1, { assets: r.assets, filter: null }))
    expect(layers(p, r.assets)).toEqual([])
    const types = new Set(mains(p).flatMap((c) => (c.transitionIn ? [c.transitionIn.type] : [])))
    expect([...types]).toEqual(['whip'])
    expect(p.look).toMatchObject({ id: 'energetic', level: 1 })
  })

  it('"make it cinematic" keeps Auto edit’s photo moves instead of adding a push-in on top', () => {
    const r = reel()
    const auto = autoEdit(r.p, r).p
    const p = chat(auto, r, (d) =>
      applyLook(d, 'cinematic', 1, { assets: r.assets, filter: null, set: true }),
    )
    expect(layers(p, r.assets)).toEqual([])
    for (const [i, c] of mains(p).entries())
      expect(c.transform.scale.keyframes).toEqual(mains(auto)[i]!.transform.scale.keyframes)
  })

  it('"add a title saying X" replaces the hook; "change the text to Y" edits it in place', () => {
    const r = reel()
    const auto = autoEdit(r.p, r).p
    let p = chat(auto, r, (d) => void putText(d, { text: 'Goa diaries', at: 'start' }))
    expect(layers(p, r.assets)).toEqual([])
    expect(
      textSpans(p)
        .filter((s) => s.start < SEC)
        .map((s) => s.clip.text),
    ).toEqual(['Goa diaries'])
    const before = textSpans(p).length
    p = chat(p, r, (d) => void editText(d, 'Day 1 in Goa'))
    expect(textSpans(p)).toHaveLength(before)
    expect(textSpans(p)[0]!.clip.text).toBe('Day 1 in Goa')
    // The edited hook is the creator's now: Auto edit keeps its words.
    expect(originOf(textSpans(p)[0]!.clip)).toBe('chat')
  })

  it('"change the text it added" edits the Auto edit hook, never adds a text', () => {
    const r = reel()
    const auto = autoEdit(r.p, r).p
    const hook = textSpans(auto)[0]!
    const p = chat(auto, r, (d) => void editText(d, 'beach mode on'))
    expect(textSpans(p)).toHaveLength(textSpans(auto).length)
    expect(textSpans(p)[0]).toMatchObject({ start: hook.start, end: hook.end })
    expect(textSpans(p)[0]!.clip.text).toBe('beach mode on')
  })

  it('"use a different song" replaces the bed; "make it louder" only turns it up', () => {
    const r = reel()
    const auto = autoEdit(r.p, r).p
    let p = chat(auto, r, (d) => void insertMusicClip(d, { asset: r.other }))
    expect(music(p)).toHaveLength(1)
    expect(music(p)[0]!.assetId).toBe(r.other.id)
    expect(layers(p, r.assets)).toEqual([])
    const id = music(p)[0]!.id
    p = chat(p, r, (d) => void musicLevel(d, 1))
    expect(music(p).map((c) => c.id)).toEqual([id])
    expect(music(p)[0]!.audio.volume).toBeGreaterThan(1)
  })

  it('"less transitions" thins Auto edit’s transitions; "no transitions" removes them', () => {
    const r = reel()
    let p = autoEdit(r.p, r, 'story', 3).p
    p = chat(p, r, (d) => applyLook(d, 'calm', 1, { assets: r.assets, filter: null }))
    const n = mains(p).filter((c) => c.transitionIn).length
    expect(n).toBeGreaterThan(1)
    p = chat(p, r, (d) => void stepTransitions(d, -1))
    expect(mains(p).filter((c) => c.transitionIn).length).toBe(n - Math.floor(n / 2))
    p = chat(p, r, (d) => void stepTransitions(d, -2))
    expect(mains(p).some((c) => c.transitionIn)).toBe(false)
    expect(layers(p, r.assets)).toEqual([])
  })

  it('"undo the zoom on pic 3" stops that photo only; "remove the zoom" stops them all', () => {
    const r = reel()
    const auto = autoEdit(r.p, r).p
    const moving = (c: MediaClip) =>
      c.autoMotion !== 'none' ||
      [c.transform.x, c.transform.y, c.transform.scale].some((a) => a.keyframes.length > 0)
    expect(mains(auto).filter(moving).length).toBeGreaterThan(2)
    const third = mains(auto)[2]!
    let p = chat(auto, r, (d) => void removeMotion(d, third.id))
    expect(moving(mains(p)[2]!)).toBe(false)
    expect(mains(p).filter(moving).length).toBe(mains(auto).filter(moving).length - 1)
    p = chat(p, r, (d) => void removeMotion(d))
    expect(mains(p).some(moving)).toBe(false)
    expect(layers(p, r.assets)).toEqual([])
  })
})

describe('looks replace each other instead of compounding', () => {
  it('cinematic then energetic is energetic alone (colour, bars, pacing, transitions)', () => {
    const r = reel()
    const look = (p: Project, id: 'cinematic' | 'energetic') =>
      chat(p, r, (d) =>
        applyLook(d, id, 1, { assets: r.assets, filter: { ref: `p/${id}`, intensity: 0.5 } }),
      )
    const direct = look(r.p, 'energetic')
    const switched = look(look(r.p, 'cinematic'), 'energetic')
    expect(switched.settings.letterbox).toBeUndefined()
    expect(mains(switched).map((c) => c.adjustments)).toEqual(
      mains(direct).map((c) => c.adjustments),
    )
    expect(mains(switched).map((c) => c.filter)).toEqual(mains(direct).map((c) => c.filter))
    expect(mains(switched).map((c) => c.transitionIn?.type ?? null)).toEqual(
      mains(direct).map((c) => c.transitionIn?.type ?? null),
    )
    expect(reelLength(switched)).toBeCloseTo(reelLength(direct), -5)
    expect(switched.look).toEqual(direct.look)
  })

  it('"make it cinematic" twice is once; "more cinematic" is a step further', () => {
    const r = reel()
    const set = (p: Project) =>
      chat(p, r, (d) => applyLook(d, 'cinematic', 1, { assets: r.assets, filter: null, set: true }))
    const once = set(r.p)
    expect(strip(set(once))).toEqual(strip(once))
    const more = chat(once, r, (d) =>
      applyLook(d, 'cinematic', 1, { assets: r.assets, filter: null }),
    )
    expect(more.look?.level).toBe(2)
    expect(mains(more)[0]!.adjustments.contrast).toBe(20)
  })

  it('reads "make it X" as the look to have and "more X" as a step', () => {
    expect(lookIsSet('make it cinematic')).toBe(true)
    expect(lookIsSet('cinematic vibes pls')).toBe(true)
    expect(lookIsSet('make it more cinematic')).toBe(false)
    expect(lookIsSet('a bit more vintage')).toBe(false)
    expect(lookIsSet('less calm')).toBe(false)
  })
})

describe('chat requests that refer to the existing edit', () => {
  const read = (q: string) => parseChatRequest(q).map(intentToRaw)
  it.each([
    ['change the text it added', [{ intent: 'edit_text', text: '' }]],
    ['change the text to Hello Goa', [{ intent: 'edit_text', text: 'Hello Goa' }]],
    ['the title should say Goa diaries', [{ intent: 'edit_text', text: 'Goa diaries' }]],
    ['change "sale" to "SALE 50%"', [{ intent: 'edit_text', text: 'SALE 50%', query: 'sale' }]],
    ['less transitions', [{ intent: 'transitions', number: -1 }]],
    ['too many transitions', [{ intent: 'transitions', number: -1 }]],
    ['no transitions, just hard cuts', [{ intent: 'transitions', number: -2 }]],
    ['add some transitions', [{ intent: 'transitions', number: 1 }]],
    ['undo the zoom on pic 3', [{ intent: 'remove_zoom', clip: 3 }]],
    ['remove the zoom', [{ intent: 'remove_zoom' }]],
    ['stop zooming on the photos', [{ intent: 'remove_zoom' }]],
    ['the song you picked is bad', [{ intent: 'music', text: '' }]],
  ])('"%s"', (q, expected) => {
    expect(read(q)).toEqual(expected)
  })

  it('never reads a font or a place as new words', () => {
    expect(read('change the text to bold')).toEqual([])
    expect(read('change the text font')).toEqual([])
  })

  it('keeps other asks next to an edit of the text', () => {
    expect(read('change the title to Day 1 in Goa and make the music quieter')).toEqual([
      { intent: 'edit_text', text: 'Day 1 in Goa' },
      { intent: 'music_quieter', number: 1 },
    ])
    expect(read('remove the transitions and make it brighter').map((i) => i.intent)).toEqual([
      'transitions',
      'brighter',
    ])
  })

  it('keeps the main track whole through all of it', () => {
    const r = reel()
    const { p } = autoEdit(r.p, r)
    const starts = mainTrackLayout(p).map((e) => e.start)
    expect(new Set(starts).size).toBe(starts.length)
  })
})
