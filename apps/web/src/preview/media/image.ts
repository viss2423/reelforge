/**
 * Still images and stickers. Bitmaps are fetched and decoded in a worker (pictures.ts) by
 * `createImageBitmap` (EXIF orientation applied, straight alpha, no colour conversion so the
 * pixels match what FFmpeg reads), downscaled to {@link MAX_IMAGE_SIDE} so a 48 MP phone photo
 * never costs 190 MB of GPU memory, and shared between clips through an LRU keyed by URL. The
 * host sends photos no larger than needed (engine `#photoOf`), so this limit is for the rest.
 */
import { LruCache } from '../lru.ts'
import { MAX_IMAGE_SIDE, type Size } from './decode.ts'
import { loadPicture, type PictureLoader } from './pictures.ts'
import type { FrameHandle, PixelSource, SourceInfo } from './source.ts'

interface Entry {
  bitmap: ImageBitmap | undefined
  error: Error | undefined
  promise: Promise<void>
}

/** URL → decoded bitmap, bounded by bytes (w·h·4). */
export class ImageCache {
  readonly #lru: LruCache<string, Entry>
  readonly #load: PictureLoader
  readonly #side: number
  /** Called when a bitmap finishes loading (or fails). */
  onLoad: (() => void) | undefined

  constructor(
    maxBytes = 192 * 1024 * 1024,
    load: PictureLoader = loadPicture,
    side: number = MAX_IMAGE_SIDE,
  ) {
    this.#load = load
    this.#side = side
    this.#lru = new LruCache(maxBytes, (_k, e) => e.bitmap?.close())
  }

  /** The entry for `url`, starting a load when absent. `known`: its size, if that is known. */
  get(url: string, known?: Size): Entry {
    let e = this.#lru.get(url)
    if (!e) {
      const entry: Entry = { bitmap: undefined, error: undefined, promise: Promise.resolve() }
      entry.promise = this.#load(url, this.#side, known)
        .then((bmp) => {
          entry.bitmap = bmp
          // re-insert with the real size so the byte budget is accurate
          if (this.#lru.peek(url) === entry) this.#lru.set(url, entry, bmp.width * bmp.height * 4)
          else bmp.close() // evicted while loading
        })
        .catch((err: unknown) => {
          entry.error = err instanceof Error ? err : new Error(String(err))
        })
        .finally(() => this.onLoad?.())
      this.#lru.set(url, entry, 1)
      e = entry
    }
    return e
  }

  retryFailed(url: string): void {
    if (this.#lru.peek(url)?.error) this.#lru.delete(url)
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
