/** A template recuts the pictures; the creator's own words and stickers are never lost. */
import { expect, it } from 'vitest'
import {
  PackManifest,
  Project,
  applyTemplate,
  insertMediaClip,
  insertStickerClip,
  insertTextClip,
  isUntouchedTemplateText,
  mainTrack,
  recutWith,
  reelLength,
  textOverlaps,
  textRect,
  textSpans,
  validateProject,
  type TextClip,
} from '../src/index.ts'
import { overlapArea } from '../src/ops/textfit.ts'
import { asset, project } from './helpers.ts'

const SEC = 1_000_000
const line = (text: string) => ({ text, preset: 'pk/none' })
const pack = PackManifest.parse({
  id: 'pk',
  version: '1.0.0',
  name: 'Pack',
  curatedAt: '2026-11-01',
  templates: [
    {
      id: 'one',
      name: 'One',
      slots: [
        { duration: 2 * SEC, text: line('ONE OPENS') },
        { duration: 3 * SEC },
        { duration: SEC, text: line('ONE ENDS') },
      ],
    },
    { id: 'two', name: 'Two', slots: [{ duration: 4 * SEC, text: line('TWO') }] },
  ],
})
const photo = asset({ kind: 'image' })

const reel = (length = 12 * SEC): Project => {
  const p = project()
  insertMediaClip(p, { trackId: mainTrack(p).id, asset: photo, duration: length })
  return p
}
const use = (p: Project, i: 0 | 1): Project => {
  recutWith(p, applyTemplate(pack.templates[i]!, [photo], { packs: [pack] }))
  expect(validateProject(p, { [photo.id]: photo })).toEqual([])
  return p
}
const words = (p: Project): string[] => textSpans(p).map((s) => s.clip.text)
const stickers = (p: Project) =>
  p.tracks.flatMap((t) => t.clips.filter((c) => c.type === 'sticker'))
const rect = (c: TextClip) => textRect(c.text, c.style, c.transform.x.value, c.transform.y.value)

it('keeps own texts and stickers as they were, and adds the template’s clear of them', () => {
  const p = reel()
  const mine = structuredClone(insertTextClip(p, { at: 0, duration: 3 * SEC, text: 'MY WORDS' }))
  const fire = structuredClone(insertStickerClip(p, { at: SEC, duration: SEC, ref: 'pk/fire' }))
  use(p, 0)
  expect(reelLength(p)).toBe(6 * SEC)
  expect(textSpans(p).find((s) => s.clip.id === mine.id)?.clip).toEqual(mine)
  expect(stickers(p)).toEqual([fire])
  expect(words(p).toSorted()).toEqual(['MY WORDS', 'ONE ENDS', 'ONE OPENS'])
  for (const [a, b] of textOverlaps(p)) expect(overlapArea(rect(a), rect(b))).toBe(0)
})

it('brings own texts and stickers inside a shorter reel, without losing one', () => {
  const p = reel(60 * SEC)
  for (let i = 0; i < 20; i++)
    insertTextClip(p, { at: i * 3 * SEC, duration: 1.5 * SEC, text: `line ${i}` })
  insertStickerClip(p, { at: 50 * SEC, duration: 2 * SEC, ref: 'pk/fire' })
  use(p, 1)
  expect(words(p).filter((w) => w.startsWith('line'))).toHaveLength(20)
  expect(stickers(p)).toHaveLength(1)
  for (const t of p.tracks)
    for (const c of t.clips) expect(c.start + c.duration).toBeLessThanOrEqual(4 * SEC)
})

it('gives a template text a free time, or leaves it out, when no height is free', () => {
  const wall = Array.from({ length: 12 }, () => 'WALL').join('\n')
  const p = reel()
  insertTextClip(p, { at: 0, duration: 2 * SEC, text: wall, style: { fontSize: 160 } })
  use(p, 1)
  const placed = textSpans(p).find((s) => s.clip.text === 'TWO')!
  expect([placed.start, placed.end]).toEqual([2 * SEC, 4 * SEC])
  const full = reel()
  insertTextClip(full, { at: 0, duration: 5 * SEC, text: wall, style: { fontSize: 160 } })
  expect(words(use(full, 1))).toEqual([wall])
})

it('a second template replaces what the first added, not what the creator changed since', () => {
  const plain = use(use(reel(), 0), 1)
  expect(words(plain)).toEqual(['TWO'])
  const p = use(reel(), 0)
  const ends = textSpans(p).find((s) => s.clip.text === 'ONE ENDS')!.clip
  ends.style.color = '#FF0000'
  // As it comes back from the server.
  const saved = Project.parse(JSON.parse(JSON.stringify(p)))
  expect(textSpans(saved).map((s) => isUntouchedTemplateText(s.clip))).toEqual([true, false])
  expect(words(use(saved, 1)).toSorted()).toEqual(['ONE ENDS', 'TWO'])
})

it('keeps a photo laid over the pictures', () => {
  const p = reel()
  const over = asset({ kind: 'image' })
  insertStickerClip(p, { at: 0, duration: SEC, ref: 'pk/fire' })
  insertMediaClip(p, {
    asset: over,
    trackId: p.tracks.find((t) => t.kind === 'overlay')!.id,
    at: 9 * SEC,
    duration: 2 * SEC,
  })
  recutWith(p, applyTemplate(pack.templates[1]!, [photo], { packs: [pack] }))
  const kept = p.tracks.flatMap((t) => t.clips).find((c) => 'assetId' in c && c.assetId === over.id)
  expect(kept!.start + kept!.duration).toBeLessThanOrEqual(4 * SEC)
})
