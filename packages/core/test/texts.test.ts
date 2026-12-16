import { describe, expect, it } from 'vitest'
import {
  deleteClips,
  editText,
  fitOverlaysToReel,
  insertStickerClip,
  insertTextClip,
  keepToPicture,
  placeHookText,
  putText,
  reelLength,
  placeTexts,
  scaleTexts,
  sec,
  textClips,
  textsMatching,
  trimClip,
  trimShot,
  trimToPicture,
  validateProject,
} from '../src/index.ts'
import { projectWithMain } from './helpers.ts'

const onScreenTogether = (p: ReturnType<typeof projectWithMain>['p']) => {
  const all = textClips(p)
  return all.flatMap((a, i) =>
    all
      .slice(i + 1)
      .filter((b) => a.start < b.start + b.duration && b.start < a.start + a.duration)
      .map((b) => `${a.text}/${b.text}`),
  )
}

describe('texts by request', () => {
  it('a text at the start rewrites the opening text, and removes others stacked on it', () => {
    const { p } = projectWithMain([sec(2), sec(2), sec(2), sec(2)])
    insertTextClip(p, { at: 0, duration: 1_500_000, text: 'quiet luxury edit' })
    insertTextClip(p, { at: 0, duration: sec(3), text: 'watch till the end' })
    expect(onScreenTogether(p)).toHaveLength(1)
    const r = putText(p, { text: 'Lisbon', at: 'start' })
    expect(r.replaced).toEqual(['quiet luxury edit', 'watch till the end'])
    expect(textClips(p).map((c) => c.text)).toEqual(['Lisbon'])
    expect(p.tracks.filter((t) => t.kind === 'text')).toHaveLength(1)
    expect(validateProject(p)).toEqual([])
  })

  it('a text at the end goes in the free slot; a second one replaces it', () => {
    const { p } = projectWithMain([sec(2), sec(2), sec(2), sec(2)])
    insertTextClip(p, { at: 0, duration: sec(2), text: 'Hook' })
    const a = putText(p, { text: 'Thanks for watching', at: 'end' })
    expect(a.clip).toMatchObject({ start: sec(5), duration: sec(3) })
    expect(a.replaced).toEqual([])
    putText(p, { text: 'Follow for more', at: 'end' })
    expect(textClips(p).map((c) => c.text)).toEqual(['Hook', 'Follow for more'])
    expect(onScreenTogether(p)).toEqual([])
    expect(p.tracks.filter((t) => t.kind === 'text')).toHaveLength(1)
  })

  it('size and place set values; repeating changes nothing more', () => {
    const { p } = projectWithMain([sec(2)])
    const c = insertTextClip(p, { at: 0, duration: sec(1), text: 'Hi' })
    expect(scaleTexts([c], 1)).toHaveLength(1)
    expect(c.style.fontSize).toBe(86)
    expect(placeTexts([c], 'top')).toHaveLength(1)
    expect(placeTexts([c], 'top')).toEqual([])
    expect(c.transform.y.value).toBe(480)
  })

  it('an end card follows the end when the picture gets shorter; no other text is lost', () => {
    const { p, clips, assets } = projectWithMain([sec(2), sec(2), sec(2), sec(2)])
    insertTextClip(p, { at: sec(3), duration: sec(2), text: 'middle' })
    putText(p, { text: 'The end', at: 'end' })
    keepToPicture(p, assets, () => deleteClips(p, [clips[3]!.id, clips[2]!.id]))
    // Half the reel: the 3 s card would cover the other text, so both keep their share.
    expect(textClips(p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['middle', sec(1.5), sec(1)],
      ['The end', sec(2.5), sec(1.5)],
    ])
    expect(validateProject(p)).toEqual([])
    for (const c of textClips(p)) expect(c.start + c.duration).toBeLessThanOrEqual(sec(4))
  })

  it('an end card squeezes in after the opening text rather than covering it', () => {
    const { p, clips, assets } = projectWithMain([sec(3), sec(3), sec(3)])
    putText(p, { text: 'Day 1', at: 'start' })
    putText(p, { text: 'Subscribe', at: 'end' })
    keepToPicture(p, assets, () => deleteClips(p, [clips[2]!.id, clips[1]!.id]))
    // 3 s left: no room after a 3 s title, so both get shorter.
    expect(textClips(p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['Day 1', 0, sec(1)],
      ['Subscribe', sec(2), sec(1)],
    ])

    const b = projectWithMain([sec(4), sec(4), sec(4)])
    putText(b.p, { text: 'Day 1', at: 'start' })
    putText(b.p, { text: 'Subscribe', at: 'end' })
    keepToPicture(b.p, b.assets, () => deleteClips(b.p, [b.clips[2]!.id]))
    // 8 s → the card keeps its 3 s at the new end; 4.5 s → it shrinks to fit after the title.
    expect(textClips(b.p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['Day 1', 0, sec(3)],
      ['Subscribe', sec(5), sec(3)],
    ])
    keepToPicture(b.p, b.assets, () => trimClip(b.p, b.clips[1]!.id, { end: sec(4) + 500_000 }))
    expect(textClips(b.p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['Day 1', 0, sec(3)],
      ['Subscribe', sec(3), 1_500_000],
    ])
    expect(validateProject(b.p)).toEqual([])
  })

  it('fitOverlaysToReel leaves clips inside the reel alone', () => {
    const { p } = projectWithMain([sec(4)])
    insertTextClip(p, { at: 0, duration: sec(1), text: 'a' })
    expect(fitOverlaysToReel(p, sec(4))).toBe(0)
  })

  it('a hook never runs past a reel shorter than the hook', () => {
    const { p } = projectWithMain([sec(1)])
    const hook = placeHookText(p, { at: 0, duration: sec(3), text: 'wait for it' })
    expect(hook.start + hook.duration).toBe(sec(1))
    expect(validateProject(p)).toEqual([])
  })

  it('keepToPicture trims texts, stickers and music that run past the reel even when its length did not change', () => {
    const { p, assets } = projectWithMain([sec(2)])
    insertTextClip(p, { at: sec(1), duration: sec(3), text: 'too long' })
    keepToPicture(p, assets, () => undefined)
    expect(textClips(p).map((c) => [c.start, c.duration])).toEqual([[sec(1), sec(1)]])
    expect(trimToPicture(p)).toBe(0)
  })

  it('two stickers that ended at the old end never land on each other', () => {
    const { p, clips, assets } = projectWithMain([sec(2), sec(2)])
    insertStickerClip(p, { at: sec(3), duration: sec(1), ref: 'p/a' })
    insertStickerClip(p, { at: 3_800_000, duration: 200_000, ref: 'p/b' })
    keepToPicture(p, assets, () => trimShot(p, clips[1]!.id, 0.5, assets))
    expect(validateProject(p)).toEqual([])
    const stickers = p.tracks.flatMap((t) => t.clips).filter((c) => c.type === 'sticker')
    for (const s of stickers) expect(s.start + s.duration).toBeLessThanOrEqual(2_500_000)
  })

  it('a list of the texts on the reel means those texts', () => {
    const { p } = projectWithMain([sec(8)])
    insertTextClip(p, { at: 0, duration: sec(2), text: 'too much going on' })
    insertTextClip(p, { at: sec(4), duration: sec(2), text: 'everyone is busy' })
    const both = 'too much going on, everyone is busy, share'
    expect(textsMatching(p, both)).toHaveLength(2)
    editText(p, 'adopt me', both)
    expect(textClips(p).map((c) => c.text)).toEqual(['adopt me', 'everyone is busy'])
    expect(() => textsMatching(p, 'something else')).toThrow('No text says')
  })

  it('a shorter reel keeps every text', () => {
    const { p, clips, assets } = projectWithMain(Array.from({ length: 10 }, () => sec(1.5)))
    const at = [
      [0, 1.8],
      [5.5, 1],
      [11.1, 1.8],
      [13.2, 1.8],
    ] as const
    for (const [from, long] of at)
      insertTextClip(p, { at: sec(from), duration: sec(long), text: `at ${from}` })
    keepToPicture(p, assets, () => {
      for (const c of clips) trimShot(p, c.id, 0.87, assets)
    })
    expect(textClips(p).map((c) => c.text)).toEqual(at.map(([from]) => `at ${from}`))
    expect(onScreenTogether(p)).toEqual([])
    const last = textClips(p).at(-1)!
    expect(last.start + last.duration).toBeLessThanOrEqual(reelLength(p))
    expect(validateProject(p)).toEqual([])
  })
})
