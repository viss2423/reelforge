import { afterEach, expect, it, vi } from 'vitest'
import { decodeBitmap, type Size } from './decode.ts'
import { ImageCache, ImageSource } from './image.ts'
import { pictureLoader, type PictureLoader } from './pictures.ts'
import type { PictureAnswer, PictureAsk } from './pictures.worker.ts'

type Decode = (from: Blob | Size, o?: ImageBitmapOptions) => Promise<Size & { close(): void }>

/** Decodes 4032×3024 photos the way a browser does. */
const browser = () => {
  const decode = vi.fn<Decode>(async (from, o = {}) => {
    const { width: w, height: h } = 'width' in from ? from : { width: 4032, height: 3024 }
    const width = o.resizeWidth ?? w
    const height = o.resizeHeight ?? Math.round((h * width) / w)
    return { width, height, close: () => undefined }
  })
  vi.stubGlobal('createImageBitmap', decode)
  return decode
}
afterEach(() => vi.unstubAllGlobals())
const MB = 1024 * 1024
const photo = { width: 4032, height: 3024 }

it('a reel of twenty photos stays decoded on a phone', async () => {
  const decode = browser()
  const fetched = vi.fn<PictureLoader>((_, max, known) => decodeBitmap(new Blob(), max, known))
  const cache = new ImageCache(160 * MB, fetched, 1440)
  const reel = Array.from({ length: 20 }, (_, i) => new ImageSource(`p${i}`, cache, photo))
  await Promise.all(reel.map((s) => s.ready))
  // Played three times.
  for (let k = 0; k < 3; k++) for (const s of reel) expect(s.frame()).not.toBeNull()
  expect(fetched).toHaveBeenCalledTimes(20)
  // Shrunk while decoding, not in a second step that would stop the picture.
  expect(decode).toHaveBeenCalledTimes(20)
  expect(reel[0]!.info).toMatchObject({ width: 1440, height: 1080 })
})

it('keeps the shape and the limit when the size it was told is wrong', async () => {
  browser()
  const cache = new ImageCache(
    160 * MB,
    (_, max, known) => decodeBitmap(new Blob(), max, known),
    1440,
  )
  const turned = new ImageSource('a', cache, { width: 1000, height: 4000 })
  const unknown = new ImageSource('b', cache)
  await Promise.all([turned.ready, unknown.ready])
  expect(turned.info!.width / turned.info!.height).toBeCloseTo(4 / 3, 1)
  expect(unknown.info).toMatchObject({ width: 1440, height: 1080 })
})

/** A worker that answers when it is told to. */
const worker = () => {
  const asked: PictureAsk[] = []
  const on = new Map<string, (e: unknown) => void>()
  const w = {
    postMessage: (m: PictureAsk) => void asked.push(m),
    addEventListener: (type: string, f: (e: unknown) => void) => void on.set(type, f),
    terminate: vi.fn<() => void>(),
  }
  return {
    asked,
    w: w as unknown as Worker,
    ended: w.terminate,
    answer: (data: PictureAnswer) => on.get('message')!({ data }),
    fail: () => on.get('error')!({}),
  }
}
const bitmap = (name: string) => ({ name, close: vi.fn<() => void>() }) as unknown as ImageBitmap

it('pictures come from the worker, each to who asked for it', async () => {
  const k = worker()
  const page = vi.fn<PictureLoader>()
  const load = pictureLoader(() => k.w, page)
  const [a, b, c] = [load('a', 1440, photo), load('b', 1440), load('c', 1440)]
  const [one, two] = [bitmap('one'), bitmap('two')]
  k.answer({ id: 1, bitmap: two })
  k.answer({ id: 0, bitmap: one })
  k.answer({ id: 2, error: 'HTTP 404' })
  expect(await a).toBe(one)
  expect(await b).toBe(two)
  await expect(c).rejects.toThrow('HTTP 404')
  expect(k.asked[0]).toEqual({ id: 0, url: 'a', max: 1440, known: photo })
  expect(page).not.toHaveBeenCalled()
})

it('what the worker cannot do is done on the page', async () => {
  const k = worker()
  const done = bitmap('page')
  const page = vi.fn<PictureLoader>(async () => done)
  const load = pictureLoader(() => k.w, page)
  const [a, b] = [load('a', 1440), load('b', 1440)]
  k.answer({ id: 0, cannot: true })
  expect(await a).toBe(done)
  // It breaks down: the one on its way and all later ones.
  k.fail()
  expect(await b).toBe(done)
  expect(await load('c', 1440, photo)).toBe(done)
  expect(page.mock.calls).toEqual([
    ['a', 1440, undefined],
    ['b', 1440, undefined],
    ['c', 1440, photo],
  ])
  expect(k.asked).toHaveLength(2)
  expect(k.ended).toHaveBeenCalledTimes(1)
})

it('a browser that starts no worker decodes on the page', async () => {
  const done = bitmap('page')
  const load = pictureLoader(
    () => {
      throw new Error('blocked')
    },
    async () => done,
  )
  expect(await load('a', 1440)).toBe(done)
})
