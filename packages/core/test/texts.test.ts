import { describe, expect, it } from 'vitest'
import {
  deleteClips,
  fitOverlaysToReel,
  insertTextClip,
  keepToPicture,
  placeText,
  placeTexts,
  scaleTexts,
  sec,
  textClips,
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
    const r = placeText(p, { text: 'Lisbon', at: 'start' })
    expect(r.replaced).toEqual(['quiet luxury edit', 'watch till the end'])
    expect(textClips(p).map((c) => c.text)).toEqual(['Lisbon'])
    expect(p.tracks.filter((t) => t.kind === 'text')).toHaveLength(1)
    expect(validateProject(p)).toEqual([])
  })

  it('a text at the end goes in the free slot; a second one replaces it', () => {
    const { p } = projectWithMain([sec(2), sec(2), sec(2), sec(2)])
    insertTextClip(p, { at: 0, duration: sec(2), text: 'Hook' })
    const a = placeText(p, { text: 'Thanks for watching', at: 'end' })
    expect(a.clip).toMatchObject({ start: sec(5), duration: sec(3) })
    expect(a.replaced).toEqual([])
    placeText(p, { text: 'Follow for more', at: 'end' })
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
    placeText(p, { text: 'The end', at: 'end' })
    keepToPicture(p, assets, () => deleteClips(p, [clips[3]!.id, clips[2]!.id]))
    // The end card keeps its 3 s at the new end; the text it lands on keeps what is before it.
    expect(textClips(p).map((c) => [c.text, c.start, c.duration])).toEqual([
      ['The end', sec(1), sec(3)],
    ])
    expect(validateProject(p)).toEqual([])
    for (const c of textClips(p)) expect(c.start + c.duration).toBeLessThanOrEqual(sec(4))
  })

  it('fitOverlaysToReel leaves clips inside the reel alone', () => {
    const { p } = projectWithMain([sec(4)])
    insertTextClip(p, { at: 0, duration: sec(1), text: 'a' })
    expect(fitOverlaysToReel(p, sec(4))).toBe(0)
  })
})
