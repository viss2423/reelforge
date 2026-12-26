/** Moods change a reel on every side together, and come off again without a trace. */
import { describe, expect, it } from 'vitest'
import {
  applyLook,
  clone,
  dropLook,
  insertMediaClip,
  insertTextClip,
  LOOK_IDS,
  LOOKS,
  mainTrack,
  mainTrackLayout,
  reelLength,
  restoreAspect,
  runStep,
  clipTargets,
  aspectKey,
  sec,
  settleLength,
  validateProject,
  type Project,
  type TextClip,
} from '../src/index.ts'
import { asset as makeAsset, project } from './helpers.ts'

const photos = ['a', 'b', 'c', 'd'].map((id) => makeAsset({ id, kind: 'image' }))
const assets = Object.fromEntries(photos.map((a) => [a.id, a]))
const reel = (): Project => {
  const p = project()
  for (const asset of photos) insertMediaClip(p, { asset, trackId: mainTrack(p).id })
  settleLength(p, sec(10), assets)
  const t = insertTextClip(p, { text: 'by the sea', at: 0, duration: sec(3) })
  t.style.color = '#7CFFB2'
  t.style.fontSize = 90
  return p
}
const words = (p: Project): TextClip[] =>
  p.tracks.flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text'))
const shots = (p: Project) => mainTrack(p).clips.flatMap((c) => (c.type === 'image' ? [c] : []))

describe('looks', () => {
  it.each(LOOK_IDS)('%s sets colour, lettering and more, and keeps what is there', (look) => {
    const p = reel()
    const before = clone(p)
    applyLook(p, look, 1, { assets, filter: { ref: 'x/f', intensity: 0.5 } })
    expect(validateProject(p)).toEqual([])
    expect(aspectKey(p, 'colour')).not.toBe(aspectKey(before, 'colour'))
    expect(aspectKey(p, 'transitions')).not.toBe(aspectKey(before, 'transitions'))
    expect(aspectKey(p, 'order')).toBe(aspectKey(before, 'order'))
    const [t] = words(p)
    expect(t!.style.fontFamily).toBe(LOOKS[look].type.fontFamily)
    expect(t).toMatchObject({ text: 'by the sea', start: 0, duration: sec(3) })
    expect(t!.style).toMatchObject({ color: '#7CFFB2', fontSize: 90 })
    dropLook(p, assets)
    expect(words(p)[0]!.style).toEqual(words(before)[0]!.style)
    expect(aspectKey(p, 'movement')).toBe(aspectKey(before, 'movement'))
    expect(shots(p).every((c) => !c.effects.length && !c.filter)).toBe(true)
  })

  it('leaves alone what is to be kept, and a font picked by hand', () => {
    const p = reel()
    words(p)[0]!.style.fontFamily = 'Lilita One'
    const before = clone(p)
    applyLook(p, 'sad', 1, { assets, keep: new Set(['length', 'movement']) })
    // Every photo comes when it came; its fades are over the one before, which stays for them.
    const starts = (q: Project) => mainTrackLayout(q).map((e) => e.start)
    expect(starts(p)).toEqual(starts(before))
    expect(reelLength(p)).toBe(reelLength(before))
    expect(aspectKey(p, 'movement')).toBe(aspectKey(before, 'movement'))
    expect(words(p)[0]!.style.fontFamily).toBe('Lilita One')
  })
})

describe('one side taken back', () => {
  it('brings the text back and keeps the rest', () => {
    const was = reel()
    const p = clone(was)
    applyLook(p, 'summer', 1, { assets })
    words(p)[0]!.text = 'something else'
    const grade = aspectKey(p, 'colour')
    restoreAspect(p, was, 'text', assets)
    expect(words(p)[0]).toMatchObject({ text: 'by the sea' })
    expect(aspectKey(p, 'text')).toBe(aspectKey(was, 'text'))
    expect(aspectKey(p, 'colour')).toBe(grade)
    expect(validateProject(p)).toEqual([])
  })
  it('brings back order, clips and length', () => {
    const was = reel()
    const p = clone(was)
    const w = { assets, targets: clipTargets(p), pinned: new Set<string>(), past: () => was }
    runStep(p, { do: 'reverse_order' }, w)
    runStep(p, { do: 'remove', clips: [2] }, w)
    settleLength(p, sec(5), assets)
    runStep(p, { do: 'restore', text: 'clips' }, w)
    expect(aspectKey(p, 'clips')).toBe(aspectKey(was, 'clips'))
    runStep(p, { do: 'restore', text: 'order' }, w)
    expect(aspectKey(p, 'order')).toBe(aspectKey(was, 'order'))
    runStep(p, { do: 'restore', text: 'length' }, w)
    expect(aspectKey(p, 'length')).toBe(aspectKey(was, 'length'))
    expect(validateProject(p)).toEqual([])
  })
  it('says so when there is nothing to take back', () => {
    const p = reel()
    const w = { assets, targets: clipTargets(p), pinned: new Set<string>() }
    expect(() => runStep(p, { do: 'restore', text: 'song' }, w)).toThrow(/song has not changed/)
    expect(() => restoreAspect(p, clone(p), 'text', assets)).toThrow(/already as before/)
  })
})
