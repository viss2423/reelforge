/** Pack names people can read, filter stills, and where new text lands. */
import { createProject, insertMediaClip, textRect, type Asset } from '@reelforge/core'
import { expect, it } from 'vitest'
import { addText } from '@/editor/panels/model/edits.ts'
import { presetName } from '@/lib/presetName.ts'
import { applyCube, parseCube } from '@/preview/color/cube.ts'

it.each([
  ['bold-itinerary-list', 'Bold Itinerary List'],
  ['festive_neon_pop', 'Festive Neon Pop'],
  ['FairytaleOfNewYork', 'Fairytale Of New York'],
  ['CozyReflective', 'Cozy Reflective'],
  ['✨ Cozy vibes & holiday magic ✨ #WinterW&', 'Cozy vibes & holiday magic'],
  ['Holiday Countdown · Driving Home for Chr', 'Holiday Countdown'],
  // Already fine: untouched.
  ['B&W Classic', 'B&W Classic'],
  ['Before / After', 'Before / After'],
  ['Walk-Through Glow', 'Walk-Through Glow'],
  ['Y2K Digicam', 'Y2K Digicam'],
  ['✨', '✨'],
])('%s reads as %s', (raw, name) => expect(presetName(raw)).toBe(name))

it('runs pixels through a filter and leaves transparency alone', () => {
  const rows: string[] = []
  for (let b = 0; b < 2; b++)
    for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${1 - r} ${1 - g} ${1 - b}`)
  const invert = parseCube(`LUT_3D_SIZE 2\n${rows.join('\n')}\n`)
  const px = new Uint8ClampedArray([255, 0, 51, 200])
  applyCube(invert, px)
  expect([...px]).toEqual([0, 255, 204, 200])
})

it('new text is big enough, off the subject and off other text', () => {
  const p = createProject({ name: 't' })
  const asset = {
    id: 'a1',
    kind: 'image',
    name: 'cat.jpg',
    width: 1080,
    height: 1920,
    subject: {
      x: 0.2,
      y: 0.35,
      w: 0.6,
      h: 0.35,
      fx: 0.5,
      fy: 0.5,
      source: 'saliency',
      faces: 0,
      confidence: 0.9,
    },
  } as unknown as Asset
  insertMediaClip(p, {
    trackId: p.tracks.find((t) => t.kind === 'main')!.id,
    asset,
    duration: 5_000_000,
  })
  const one = addText(p, 0, undefined, { a1: asset })
  expect(one.style.fontSize).toBe(120)
  const a = textRect(one.text, one.style, one.transform.x.value, one.transform.y.value)
  expect(a.y1 < 0.35 * 1920 || a.y0 > 0.7 * 1920).toBe(true)
  const two = addText(p, 0, undefined, { a1: asset })
  const b = textRect(two.text, two.style, two.transform.x.value, two.transform.y.value)
  expect(a.y1 <= b.y0 || b.y1 <= a.y0).toBe(true)
})
