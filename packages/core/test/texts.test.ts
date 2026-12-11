import { describe, expect, it } from 'vitest'
import {
  deleteClips,
  fitOverlaysToReel,
  insertStickerClip,
  insertTextClip,
  keepToPicture,
  placeHookText,
  putText,
  placeTexts,
  scaleTexts,
  sec,
  textClips,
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

  it('an end card follows the end when the picture gets shorter; other texts are trimmed', () => {
    const { p, clips, assets } = projectWithMain([sec(2), sec(2), sec(2), sec(2)])
    insertTextClip(p, { at: sec(3), duration: sec(2), text: 'middle' })
    putText(p, { text: 'The end', at: 'end' })
    keepToPicture(p, assets, () => deleteClips(p, [clips[3]!.id, clips[2]!.id]))
    // The end card keeps its 3 s at the new end; the text it lands on keeps what is before it.
    expect(textClips(p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['The end', sec(1), sec(3)],
    ])
    expect(validateProject(p)).toEqual([])
    for (const c of textClips(p)) expect(c.start + c.duration).toBeLessThanOrEqual(sec(4))
  })

  it('an end card squeezes in after the opening text rather than covering it', () => {
    const { p, clips, assets } = projectWithMain([sec(3), sec(3), sec(3)])
    putText(p, { text: 'Day 1', at: 'start' })
    putText(p, { text: 'Subscribe', at: 'end' })
    keepToPicture(p, assets, () => deleteClips(p, [clips[2]!.id, clips[1]!.id]))
    // 3 s left: no room after a 3 s title, so the card takes the end and the title keeps
    // what is before it.
    expect(textClips(p).map((c) => c.text)).toEqual(['Subscribe'])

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
})
