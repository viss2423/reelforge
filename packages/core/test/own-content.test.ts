/**
 * What the creator put on the reel is never lost: whatever Auto edit, a look or a template does
 * to the pictures, every text, sticker and overlay clip of theirs is still there, inside the
 * reel, long enough to see and on a track of its own time.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  LOOK_IDS,
  TemplatePreset,
  applyLook,
  applyTemplate,
  assembleAutoEdit,
  bringInside,
  insertMediaClip,
  insertStickerClip,
  insertTextClip,
  keepToPicture,
  mainTrack,
  recutWith,
  reelLength,
  textOverlaps,
  textSpans,
  validateProject,
  type Asset,
  type Clip,
  type EditStyleId,
  type MediaClip,
  type Project,
  type StickerClip,
} from '../src/index.ts'
import { ownLayers } from '../src/ops/clear.ts'
import { signTemplateText } from '../src/ops/origin.ts'
import { areaOf, overlapArea } from '../src/ops/textfit.ts'
import { asset, project } from './helpers.ts'

const SEC = 1_000_000
const RUNS = Number(process.env.FC_RUNS ?? 150)
const photos = Array.from({ length: 5 }, () => asset({ kind: 'image' }))
const inset = asset({ kind: 'image' })
const film = asset({ duration: 8 * SEC })
const song = asset({ kind: 'audio', duration: 60 * SEC, hasVideo: false })
const assets: Record<string, Asset> = Object.fromEntries(
  [...photos, inset, film, song].map((a) => [a.id, a]),
)

interface Own {
  kind: 'text' | 'sticker' | 'photo' | 'video'
  /** Shares of the reel (‰). */
  at: number
  long: number
  y: number
  /** Of a sticker or overlay clip. */
  scale?: number
}

const reel = (length: number, own: readonly Own[] = []): Project => {
  const p = project()
  for (const a of photos)
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: length / photos.length })
  own.forEach((o, i) => {
    const at = Math.round((length * o.at) / 1000)
    const duration = Math.max(40_000, Math.round((length * o.long) / 1000))
    const place = (c: MediaClip | StickerClip): void => {
      c.transform.y.value = o.y
      c.transform.scale.value = o.scale ?? 1
    }
    if (o.kind === 'text')
      insertTextClip(p, { at, duration, text: `own ${i}` }).transform.y.value = o.y
    else if (o.kind === 'sticker') place(insertStickerClip(p, { at, duration, ref: 'pk/fire' }))
    else {
      // An overlay clip needs a track: the first sticker makes one.
      const at0 = insertStickerClip(p, { at, duration, ref: 'pk/base' })
      const track = p.tracks.find((t) => t.clips.includes(at0))!
      track.clips = track.clips.filter((c) => c !== at0)
      const media = o.kind === 'photo' ? inset : film
      place(insertMediaClip(p, { trackId: track.id, asset: media, at, duration }))
    }
  })
  return p
}

const over = (p: Project): Clip[] =>
  p.tracks.filter((t) => t.kind === 'text' || t.kind === 'overlay').flatMap((t) => t.clips)

/** Auto edit as the editor runs it: with a hook, lines and an ending of its own. */
const autoEdit = (
  p: Project,
  seconds: number,
  style: EditStyleId = 'energetic',
  seed = 3,
): void => {
  const beats = Array.from({ length: 140 }, (_, i) => i * 400_000)
  assembleAutoEdit(
    p,
    {
      moments: photos.map((a, i) => ({
        assetId: a.id,
        start: 0,
        end: 2 * SEC,
        role: i ? 'value' : 'hook',
      })),
      music: { asset: song, in: 0, beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      hookText: { text: 'AUTO HOOK' },
      creative: { style, seed, target: seconds * SEC, lines: ['auto line', 'auto line 2'] },
    },
    assets,
  )
}
const look = (p: Project, id: (typeof LOOK_IDS)[number], level = 1): void =>
  keepToPicture(p, assets, () => {
    applyLook(p, id, level, { assets, filter: null })
  })
const template = (p: Project, seconds: number): void => {
  const t = TemplatePreset.parse({
    id: 't',
    name: 'T',
    slots: photos.map((_, i) => ({
      duration: (seconds * SEC) / photos.length,
      ...(i % 2 ? {} : { text: { text: `template ${i}`, preset: 'pk/none' } }),
    })),
  })
  recutWith(p, applyTemplate(t, photos, { packs: [] }))
}

/** What went wrong with the clips `mine` (as they were before the edit). */
const missing = (p: Project, mine: readonly Clip[]): string[] => {
  const now = new Map(over(p).map((c) => [c.id, c]))
  const end = reelLength(p)
  return mine.flatMap((was) => {
    const c = now.get(was.id)
    const name = was.type === 'text' ? was.text : was.type
    if (!c) return [`${name} is gone`]
    if (c.type === 'text' && was.type === 'text' && c.text !== was.text) return [`${name} reworded`]
    if (c.start + c.duration > end) return [`${name} runs past the end`]
    // Readable, unless the reel itself is too short for that.
    if (c.duration < Math.min(was.duration, 500_000, end)) return [`${name} is a flash`]
    return []
  })
}
/** Lines Auto edit or a template wrote that are drawn over a sticker or photo of the creator. */
const overOwn = (p: Project): string[] =>
  textSpans(p).flatMap((s) =>
    s.clip.text.startsWith('own')
      ? []
      : ownLayers(p, assets).flatMap((l) =>
          l.start < s.end && l.end > s.start && overlapArea(areaOf(s.clip), l.area) > 0
            ? [`${s.clip.text} lies on a ${l.clip.type}`]
            : [],
        ),
  )
const problems = (p: Project, mine: readonly Clip[]): string[] => [
  ...missing(p, mine),
  ...overOwn(p),
  ...validateProject(p, assets).map((i) => i.message),
]
/** Texts drawn over each other at the same time. */
const covered = (p: Project): string[] =>
  textOverlaps(p)
    .filter(([a, b]) => overlapArea(areaOf(a), areaOf(b)) > 0)
    .map(([a, b]) => `${a.text} / ${b.text}`)

const own = (kind: Own['kind'], at: number, long: number, y = 960): Own => ({ kind, at, long, y })

describe('Auto edit', () => {
  it.each([
    ['one title', [own('text', 0, 120)]],
    ['two titles at once', [own('text', 0, 120, 480), own('text', 0, 80, 1200)]],
    ['a line half a second in', [own('text', 24, 60)]],
  ])('leaves %s made by hand as it was, and adds no hook over it', (_name, items) => {
    const p = reel(25 * SEC, items)
    const mine = structuredClone(over(p))
    // Auto edit, then again with another seed.
    for (const seed of [7, 8]) {
      autoEdit(p, 10, 'energetic', seed)
      for (const c of mine) expect(over(p)).toContainEqual(c)
      expect(textSpans(p).map((s) => s.clip.text)).not.toContain('AUTO HOOK')
    }
  })

  it('still replaces the hook of an earlier run', () => {
    const p = reel(25 * SEC)
    autoEdit(p, 10, 'energetic', 7)
    autoEdit(p, 10, 'energetic', 8)
    expect(textSpans(p).filter((s) => s.clip.text === 'AUTO HOOK')).toHaveLength(1)
  })

  it('brings a photo laid over the end of a long reel inside the short one', () => {
    const p = reel(25 * SEC, [own('photo', 680, 80), own('sticker', 880, 120)])
    const mine = structuredClone(over(p))
    autoEdit(p, 10)
    expect(problems(p, mine)).toEqual([])
    expect(over(p).find((c) => c.type === 'image')!.duration).toBe(2 * SEC)
  })

  it.each([
    [12, 'one after the other'],
    [30, 'at free heights'],
    [60, 'at free heights'],
  ])('keeps %i short texts, readable, %s', (n, how) => {
    const p = reel(
      90 * SEC,
      Array.from({ length: n }, (_, i) => own('text', Math.floor((i * 1000) / n), 11)),
    )
    const mine = structuredClone(over(p))
    autoEdit(p, 10)
    expect(problems(p, mine)).toEqual([])
    expect(covered(p)).toEqual([])
    // Auto edit's own lines make room.
    expect(textOverlaps(p).length > 0).toBe(how === 'at free heights')
  })
})

describe('generated lines and the creator’s stickers and photos', () => {
  const hook = (p: Project) => textSpans(p).find((s) => s.clip.text === 'AUTO HOOK')
  const boxOf = (p: Project) => areaOf(hook(p)!.clip)

  it('go to a free height beside a sticker that is there all along', () => {
    const alone = reel(8 * SEC)
    autoEdit(alone, 8)
    const y = hook(alone)!.clip.transform.y.value
    // Right where the hook would go: 540 px high.
    const p = reel(8 * SEC, [own('sticker', 0, 1000, y)])
    const mine = structuredClone(over(p))
    autoEdit(p, 8)
    for (const c of mine) expect(over(p)).toContainEqual(c)
    const box = boxOf(p)
    expect(box.y0 >= y + 270 || box.y1 <= y - 270).toBe(true)
    expect(hook(p)!.clip.duration).toBe(hook(alone)!.clip.duration)
    expect(textSpans(p)).toHaveLength(textSpans(alone).length)
    expect(overOwn(p)).toEqual([])
  })

  it('go to a free time when a photo leaves no height', () => {
    // Over the whole picture from 1.36 s on.
    const p = reel(8 * SEC, [own('photo', 170, 830)])
    const mine = structuredClone(over(p))
    autoEdit(p, 8)
    expect(over(p)).toContainEqual(mine[0])
    expect(textSpans(p).map((s) => [s.clip.text, s.start, s.end])).toEqual([
      ['AUTO HOOK', 0, 1.36 * SEC],
    ])
  })

  it('are left out when a photo covers the picture all along', () => {
    for (const edit of [(p: Project) => autoEdit(p, 8), (p: Project) => template(p, 8)]) {
      const p = reel(8 * SEC, [own('photo', 0, 1000)])
      const mine = structuredClone(over(p))
      edit(p)
      expect(over(p)).toEqual(mine)
    }
  })

  it('stay on a video that is the whole picture for a while, not on a smaller one', () => {
    const withVideo = (scale: number): Project => {
      const p = reel(8 * SEC, [{ ...own('video', 0, 1000), scale }])
      const video = over(p)[0] as MediaClip
      video.fit = 'contain'
      autoEdit(p, 8)
      return p
    }
    // 16:9 film: 1080 by 608 px at scale 1, more than the whole canvas at 3.2.
    expect(hook(withVideo(3.2))!.clip.transform.y.value).toBe(620)
    const small = withVideo(1)
    expect(overOwn(small)).toEqual([])
    expect(boxOf(small).y1).toBeLessThanOrEqual(960 - 303)
  })

  it('of a template go beside a sticker too', () => {
    const p = reel(8 * SEC, [own('sticker', 0, 1000, 960)])
    const mine = structuredClone(over(p))
    template(p, 8)
    expect(over(p)).toContainEqual(mine[0])
    expect(textSpans(p)).toHaveLength(3)
    expect(overOwn(p)).toEqual([])
  })

  it('make room when a look brings a sticker under them', () => {
    const p = reel(25 * SEC)
    autoEdit(p, 25)
    const end = textSpans(p).at(-1)!
    // Where nothing is written, on the height of the last line.
    const s = insertStickerClip(p, { at: end.start - 2 * SEC, duration: SEC, ref: 'pk/fire' })
    s.transform.y.value = end.clip.transform.y.value
    expect(overOwn(p)).toEqual([])
    const from = reelLength(p)
    s.start = from - 0.4 * SEC
    end.clip.duration = s.start - end.start
    keepToPicture(p, assets, () => {
      const last = mainTrack(p).clips.at(-1)!
      last.duration -= SEC
    })
    expect(over(p).find((c) => c.id === s.id)!.duration).toBe(SEC)
    expect(overOwn(p)).toEqual([])
    expect(textSpans(p).at(-1)!.clip.id).toBe(end.clip.id)
  })

  it('a hook ends before a text of theirs, also when a template text comes first', () => {
    const p = reel(12 * SEC)
    template(p, 12)
    const [first] = textSpans(p)
    first!.clip.start = SEC
    first!.clip.duration = 0.25 * SEC
    signTemplateText(first!.clip)
    insertTextClip(p, { at: 1.3 * SEC, duration: 0.6 * SEC, text: 'own 0' })
    autoEdit(p, 12)
    expect(textSpans(p).map((s) => s.clip.text)).toContain('own 0')
    expect(hook(p)!.end).toBeLessThanOrEqual(1.3 * SEC)
  })
})

describe('a look', () => {
  it('that shortens the reel moves the end sticker beside an overlay photo, not over it', () => {
    const p = reel(25 * SEC, [own('photo', 680, 80), own('sticker', 880, 120)])
    // Both on one track, as when placed one after the other.
    expect(p.tracks.filter((t) => t.kind === 'overlay')).toHaveLength(1)
    const mine = structuredClone(over(p))
    look(p, 'energetic')
    expect(reelLength(p)).toBeLessThan(20 * SEC)
    expect(problems(p, mine)).toEqual([])
    const photo = over(p).find((c) => c.type === 'image')!
    expect([photo.start, photo.duration]).toEqual([17 * SEC, 2 * SEC])
  })
})

it('texts that follow each other on two tracks still do when the reel gets shorter', () => {
  const p = reel(12 * SEC, [own('text', 0, 250), own('text', 750, 250)])
  const texts = p.tracks.find((t) => t.kind === 'text')!
  p.tracks.push({ ...structuredClone(texts), id: 't_2', clips: [texts.clips.pop()!] })
  const mine = structuredClone(over(p))
  keepToPicture(p, assets, () => {
    mainTrack(p).clips.splice(2)
  })
  expect(reelLength(p)).toBeLessThan(5 * SEC)
  expect(problems(p, mine)).toEqual([])
  expect(textOverlaps(p)).toEqual([])
})

it.each(['energetic', 'cinematic', 'party'] as const)(
  'the next template replaces the texts of the last one, also after the %s look',
  (id) => {
    const p = reel(25 * SEC)
    template(p, 25)
    look(p, id)
    template(p, 12)
    expect(textSpans(p).map((s) => s.clip.text)).toEqual(['template 0', 'template 2', 'template 4'])
  },
)

it('a template line that Auto edit moved behind its title still makes room for a photo', () => {
  const p = reel(5 * SEC, [
    { ...own('photo', 0, 115, 480), scale: 0.6 },
    { ...own('text', 400, 1, 300), scale: 0.3 },
    { ...own('video', 0, 115, 1300), scale: 0.3 },
    { ...own('text', 240, 161, 300), scale: 0.3 },
  ])
  const mine = structuredClone(over(p))
  template(p, 10)
  autoEdit(p, 10, 'chill', 42)
  look(p, 'party', 2)
  expect(problems(p, mine)).toEqual([])
})

describe('an overlay photo at the end of a reel made shorter', () => {
  it('is moved when little of it would be left, trimmed when most of it is', () => {
    for (const [at, start, duration] of [
      [900, 23 * SEC, 2 * SEC],
      [940, 23.5 * SEC, 1.5 * SEC],
    ] as const) {
      const p = reel(25 * SEC, [own('photo', at, 80)])
      const photo = over(p)[0]!
      // Neither ran to the old end.
      photo.start = at === 900 ? 24.5 * SEC : 23.5 * SEC
      bringInside(p, 60 * SEC)
      expect([photo.start, photo.duration]).toEqual([start, duration])
    }
  })
})

describe('own texts, stickers and overlays, at random', () => {
  const things = fc.array(
    fc.record<Own>({
      kind: fc.constantFrom('text', 'text', 'sticker', 'photo', 'video'),
      at: fc.nat(990),
      long: fc.integer({ min: 1, max: 400 }),
      y: fc.constantFrom(300, 480, 960, 1300),
      scale: fc.constantFrom(0.3, 0.6, 1),
    }),
    { minLength: 1, maxLength: 24 },
  )
  const lengths = fc.constantFrom(5, 12, 30, 60)
  const edits: Record<string, (p: Project, seconds: number, seed: number) => void> = {
    'Auto edit': (p, s, seed) =>
      autoEdit(
        p,
        s,
        (['energetic', 'story', 'cinematic', 'chill', 'natural'] as const)[seed % 5]!,
        seed,
      ),
    'Auto edit twice': (p, s, seed) => {
      autoEdit(p, s, 'energetic', seed)
      autoEdit(p, Math.max(3, s / 2), 'story', seed + 1)
    },
    'a template': (p, s) => template(p, s),
    'a template, then Auto edit, then a look': (p, s, seed) => {
      template(p, s)
      autoEdit(p, s, 'chill', seed)
      look(p, LOOK_IDS[seed % LOOK_IDS.length]!, 2)
    },
    ...Object.fromEntries(
      LOOK_IDS.map((id) => [
        `the ${id} look`,
        (p: Project, _s: number, seed: number) => look(p, id, 1 + (seed % 3)),
      ]),
    ),
  }
  it.each(Object.entries(edits))(
    '%s loses none of them',
    (_name, edit) => {
      fc.assert(
        fc.property(
          lengths,
          things,
          fc.constantFrom(3, 6, 10, 20),
          fc.nat(50),
          (from, items, to, seed) => {
            const p = reel(from * SEC, items)
            const mine = structuredClone(over(p))
            edit(p, to, seed)
            expect(problems(p, mine)).toEqual([])
          },
        ),
        { numRuns: RUNS },
      )
    },
    120_000,
  )
})
