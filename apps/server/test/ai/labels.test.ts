/** What a photo shows (ai/labels.ts), what it is framed on, and how the hook writer is told. */
import type { Asset, AssetSubject } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { COCO, labelsOf, mainThing } from '../../src/ai/labels.ts'
import { copyPrompt, summarise } from '../../src/ai/llm/copywriter.ts'
import { withThings } from '../../src/ai/subject.ts'
import { backfillSubjects } from '../../src/media/jobs.ts'

const det = (name: string, w = 40, h = 40, score = 0.9, x = 10, y = 20) => ({
  x,
  y,
  w,
  h,
  score,
  label: COCO.indexOf(name),
})
const found: AssetSubject = {
  x: 0.3,
  y: 0.3,
  w: 0.2,
  h: 0.2,
  fx: 0.4,
  fy: 0.4,
  source: 'saliency',
  faces: 0,
  confidence: 1,
}

describe('photo labels', () => {
  it('knows the 80 classes', () => {
    expect(COCO).toHaveLength(80)
    expect([COCO[0], COCO[15], COCO[16], COCO[79]]).toEqual(['person', 'cat', 'dog', 'toothbrush'])
  })

  it('names what the photo is about: biggest first, no furniture, nothing tiny or unsure', () => {
    const dets = [
      det('cat', 20, 20),
      det('cat', 15, 15),
      det('person', 60, 60),
      det('couch', 90, 90),
      det('dog', 5, 5),
      det('horse', 50, 50, 0.4),
    ]
    expect(labelsOf(dets, 100, 100)).toEqual(['person', '2 cats'])
    expect(labelsOf([det('person'), det('person')], 100, 100)).toEqual(['2 people'])
  })

  it('frames an animal whole, keeping a face found on it', () => {
    const cat = det('cat')
    expect(mainThing([cat], 100, 100)).toBe(cat)
    expect(withThings(found, [cat], 100, 100)).toMatchObject({
      x: 0.1,
      y: 0.2,
      w: 0.4,
      h: 0.4,
      fx: 0.3,
      labels: ['cat'],
    })
    const face = { ...found, source: 'face' as const, faces: 1 }
    expect(withThings(face, [cat], 100, 100)).toMatchObject({ fx: 0.4, fy: 0.4, source: 'face' })
    // People come first: their framing stays.
    expect(withThings(found, [cat, det('person')], 100, 100)).toMatchObject({ x: 0.3, fx: 0.4 })
  })

  it('tells the hook writer what the photos show', () => {
    expect(summarise(['cat', 'cat', '2 cats'])).toBe('cat (in most), several cats')
    expect(copyPrompt({ shows: ['cat', 'cat'] })).toContain(
      'The photos show: cat (in all of them).',
    )
    expect(copyPrompt({})).not.toContain('photos show')
  })

  it('looks again at photos from before, once', () => {
    const photo = (id: string, subject?: AssetSubject) =>
      ({ id, kind: 'image', thumbnails: 'ready', ...(subject ? { subject } : {}) }) as Asset
    const assets = [photo('a'), photo('b', found), photo('c', { ...found, labels: [] })]
    const ids: string[] = []
    const queue = (_: string, p: { assetId: string }) => ids.push(p.assetId)
    expect(backfillSubjects(assets, queue)).toBe(1)
    expect(backfillSubjects(assets, queue, true)).toBe(2)
    expect(ids).toEqual(['a', 'a', 'b'])
  })
})
