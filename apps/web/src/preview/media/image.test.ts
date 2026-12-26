import { afterEach, expect, it, vi } from 'vitest'
import { ImageCache, ImageSource } from './image.ts'

type Size = { width: number; height: number }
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
  const fetched = vi.fn<(url: string) => Promise<Blob>>(async () => new Blob())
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

it('fetches what failed again once it is told to, and nothing else', async () => {
  browser()
  let down = true
  const fetched = vi.fn<(url: string) => Promise<Blob>>(async (url) => {
    if (down && url !== 'here') throw new Error('no connection')
    return new Blob()
  })
  const cache = new ImageCache(160 * MB, fetched, 1440)
  const [here, small] = [new ImageSource('here', cache), new ImageSource('small', cache)]
  await Promise.all([here.ready, small.ready])
  expect([small.error?.message, cache.failedCount]).toEqual(['no connection', 1])
  down = false
  cache.retryFailed()
  await small.ready
  expect([small.error, cache.failedCount]).toEqual([undefined, 0])
  expect(fetched.mock.calls.map(([url]) => url)).toEqual(['here', 'small', 'small'])
})

it('keeps the shape and the limit when the size it was told is wrong', async () => {
  browser()
  const cache = new ImageCache(160 * MB, async () => new Blob(), 1440)
  const turned = new ImageSource('a', cache, { width: 1000, height: 4000 })
  const unknown = new ImageSource('b', cache)
  await Promise.all([turned.ready, unknown.ready])
  expect(turned.info!.width / turned.info!.height).toBeCloseTo(4 / 3, 1)
  expect(unknown.info).toMatchObject({ width: 1440, height: 1080 })
})
