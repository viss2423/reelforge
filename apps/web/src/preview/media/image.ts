/**
 * Still images and stickers. Bitmaps are decoded off the main thread by
 * `createImageBitmap` (EXIF orientation applied, straight alpha, no colour conversion so the
 * pixels match what FFmpeg reads), downscaled to {@link MAX_IMAGE_SIDE} so a 48 MP phone photo
 * never costs 190 MB of GPU memory, and shared between clips through an LRU keyed by URL. The
 * host sends photos no larger than needed (engine `#photoOf`), so this limit is for the rest.
 */
import { LruCache } from '../lru.ts'
import type { FrameHandle, PixelSource, SourceInfo } from './source.ts'

/** Longest side kept for stills: the canvas is 1080×1920, autoMotion zooms ≤ 1.15×. */
export const MAX_IMAGE_SIDE = 2304

type Size = { width: number; height: number }

/** Size (w, h) that fits `MAX_IMAGE_SIDE` preserving aspect, or null when no resize needed. */
export function fitImageSize(w: number, h: number, max = MAX_IMAGE_SIDE): [number, number] | null {
  const long = Math.max(w, h)
  if (long <= max || long <= 0) return null
  const k = max / long
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
}

type Fetcher = (url: string) => Promise<Blob>

const defaultFetch: Fetcher = async (url) => {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`)
  return res.blob()
}

/**
 * Shrinks while decoding when the size is known: browsers do that beside the page, and shrinking
 * a bitmap afterwards stops the picture for as long as it takes (100 ms for 12 MP).
 */
async function decodeBitmap(blob: Blob, max: number, known?: Size): Promise<ImageBitmap> {
  const opts: ImageBitmapOptions = {
    imageOrientation: 'from-image',
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  }
  const fit = known && fitImageSize(known.width, known.height, max)
  const full = await createImageBitmap(
    blob,
    // The width alone: a photo is never pulled out of shape by a size that was wrong.
    fit ? { ...opts, resizeWidth: fit[0], resizeQuality: 'high' } : opts,
  )
  const size = fitImageSize(full.width, full.height, max)
  if (!size) return full
  const small = await createImageBitmap(full, {
    ...opts,
    resizeWidth: size[0],
    resizeHeight: size[1],
    resizeQuality: 'high',
  })
  full.close()
  return small
}

interface Entry {
  bitmap: ImageBitmap | undefined
  error: Error | undefined
  promise: Promise<void>
}

/** URL → decoded bitmap, bounded by bytes (w·h·4). */
export class ImageCache {
  readonly #lru: LruCache<string, Entry>
  readonly #fetch: Fetcher
  readonly #side: number
  readonly #failed = new Set<string>()
  /** Called when a bitmap finishes loading (or fails). */
  onLoad: (() => void) | undefined

  constructor(
    maxBytes = 192 * 1024 * 1024,
    fetcher: Fetcher = defaultFetch,
    side: number = MAX_IMAGE_SIDE,
  ) {
    this.#fetch = fetcher
    this.#side = side
    this.#lru = new LruCache(maxBytes, (_k, e) => e.bitmap?.close())
  }

  /** The entry for `url`, starting a load when absent. `known`: its size, if that is known. */
  get(url: string, known?: Size): Entry {
    let e = this.#lru.get(url)
    if (!e) {
      const entry: Entry = { bitmap: undefined, error: undefined, promise: Promise.resolve() }
      entry.promise = this.#fetch(url)
        .then((blob) => decodeBitmap(blob, this.#side, known))
        .then((bmp) => {
          entry.bitmap = bmp
          // re-insert with the real size so the byte budget is accurate
          if (this.#lru.peek(url) === entry) this.#lru.set(url, entry, bmp.width * bmp.height * 4)
          else bmp.close() // evicted while loading
        })
        .catch((err: unknown) => {
          entry.error = err instanceof Error ? err : new Error(String(err))
          if (this.#lru.peek(url) === entry) this.#failed.add(url)
        })
        .finally(() => this.onLoad?.())
      this.#lru.set(url, entry, 1)
      e = entry
    }
    return e
  }

  /** How many could not be had. */
  get failedCount(): number {
    return this.#failed.size
  }

  /** Forgets what failed, so that it is fetched again when it is next wanted. */
  retryFailed(): void {
    for (const url of this.#failed) if (this.#lru.peek(url)?.error) this.#lru.delete(url)
    this.#failed.clear()
  }

  get bytes(): number {
    return this.#lru.size
  }

  clear(): void {
    this.#lru.clear()
  }
}

/** A still image as a {@link PixelSource} (time-independent). */
export class ImageSource implements PixelSource {
  readonly kind = 'image'
  readonly #url: string
  readonly #cache: ImageCache
  readonly #size: Size | undefined
  #bitmap: ImageBitmap | undefined
  #version = 0
  readonly #handle = {
    image: null as unknown as TexImageSource,
    timestamp: 0,
    exact: true,
    version: 0,
  }

  constructor(url: string, cache: ImageCache, size?: Size) {
    this.#url = url
    this.#cache = cache
    this.#size = size
    this.#entry()
  }

  #entry(): Entry {
    return this.#cache.get(this.#url, this.#size)
  }

  get info(): SourceInfo | undefined {
    const b = this.#entry().bitmap
    return b ? { width: b.width, height: b.height, rotation: 0, duration: 0 } : undefined
  }

  get error(): Error | undefined {
    return this.#entry().error
  }

  /** Resolves once the bitmap is decoded (or failed). */
  get ready(): Promise<void> {
    return this.#entry().promise
  }

  want(): void {
    // stills need no scheduling; touching the cache keeps the bitmap hot in the LRU
    this.#entry()
  }

  frame(): FrameHandle | null {
    const b = this.#entry().bitmap
    if (!b) return null
    if (b !== this.#bitmap) {
      this.#bitmap = b
      this.#version++
    }
    const h = this.#handle
    h.image = b
    h.version = this.#version
    return h
  }

  close(): void {
    this.#bitmap = undefined
  }
}
