import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Packs } from '@/api/schemas.ts'
import {
  MAX_FONT_LOADS,
  isPackFontReady,
  loadPackFont,
  pickFontFile,
  resetPackFontsForTest,
} from '@/lib/packFontLoader.ts'

const file = (path: string, weight: number, italic = false) => ({
  path,
  sha256: 'x',
  size: 1,
  weight,
  italic,
})

const packs = {
  index: {
    fonts: [
      {
        family: 'Montserrat',
        license: 'OFL-1.1',
        files: [file('fonts/M-600.ttf', 600), file('fonts/M-900.ttf', 900)],
      },
      {
        family: 'Playfair Display',
        license: 'OFL-1.1',
        files: [file('fonts/P-400.ttf', 400), file('fonts/P-400i.ttf', 400, true)],
      },
      ...['A', 'B', 'C', 'D'].map((f) => ({
        family: f,
        license: 'OFL-1.1',
        files: [file(`fonts/${f}.ttf`, 400)],
      })),
    ],
  },
} as unknown as Packs

/** FontFace stand-in whose loads finish when the test says so. */
class FakeFace {
  static made: FakeFace[] = []
  settle!: (ok: boolean) => void
  private done: Promise<void>
  constructor(
    readonly family: string,
    readonly source: string,
    readonly desc: FontFaceDescriptors,
  ) {
    this.done = new Promise((res, rej) => {
      this.settle = (ok) => (ok ? res() : rej(new Error('bad font')))
    })
    FakeFace.made.push(this)
  }
  load() {
    return this.done.then(() => this)
  }
}

const added: unknown[] = []
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  FakeFace.made = []
  added.length = 0
  resetPackFontsForTest()
  vi.stubGlobal('FontFace', FakeFace)
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { add: (f: unknown) => added.push(f) },
  })
})
afterEach(() => resetPackFontsForTest())

describe('pickFontFile', () => {
  it('picks the nearest weight, heavier on ties, and the matching style', () => {
    const pick = (family: string, weight: number, italic = false) =>
      pickFontFile(packs, { family, weight, italic })?.path
    expect(pick('Montserrat', 800)).toBe('fonts/M-900.ttf')
    expect(pick('Montserrat', 600)).toBe('fonts/M-600.ttf')
    expect(pick('Montserrat', 750)).toBe('fonts/M-900.ttf')
    expect(pick('Montserrat', 400)).toBe('fonts/M-600.ttf')
    expect(pick('Playfair Display', 700, true)).toBe('fonts/P-400i.ttf')
    expect(pick('Montserrat', 800, true)).toBe('fonts/M-900.ttf')
    expect(pick('Nope', 400)).toBeUndefined()
  })
})

describe('loadPackFont', () => {
  it('nothing is fetched or registered until a face is asked for', () => {
    expect(isPackFontReady(packs, { family: 'A', weight: 400, italic: false })).toBe(false)
    expect(FakeFace.made).toHaveLength(0)
    expect(added).toHaveLength(0)
  })

  it(`loads at most ${MAX_FONT_LOADS} faces at a time and registers them once loaded`, async () => {
    const reqs = ['A', 'B', 'C', 'D'].map((family) => ({ family, weight: 400, italic: false }))
    const done = reqs.map((r) => loadPackFont(packs, r))
    // Asking twice doesn't start a second download.
    void loadPackFont(packs, reqs[0]!)
    expect(FakeFace.made.map((f) => f.family)).toEqual(['A', 'B'])
    expect(added).toHaveLength(0)

    FakeFace.made[0]!.settle(true)
    await flush()
    expect(added).toHaveLength(1)
    expect(isPackFontReady(packs, reqs[0]!)).toBe(true)
    expect(FakeFace.made.map((f) => f.family)).toEqual(['A', 'B', 'C'])
    expect(FakeFace.made[0]!.desc).toMatchObject({
      weight: '400',
      style: 'normal',
      display: 'swap',
    })
    expect(FakeFace.made[0]!.source).toContain('fonts/A.ttf')

    // A failed face frees its slot and is not registered.
    FakeFace.made[1]!.settle(false)
    FakeFace.made[2]!.settle(true)
    await flush()
    FakeFace.made[3]!.settle(true)
    await expect(Promise.all(done)).resolves.toEqual([true, false, true, true])
    expect(added).toHaveLength(3)
    expect(isPackFontReady(packs, reqs[1]!)).toBe(false)
  })

  it('unknown families resolve false without loading', async () => {
    await expect(loadPackFont(packs, { family: 'Nope', weight: 400, italic: false })).resolves.toBe(
      false,
    )
    expect(isPackFontReady(packs, { family: 'Nope', weight: 400, italic: false })).toBe(true)
    expect(FakeFace.made).toHaveLength(0)
  })
})
