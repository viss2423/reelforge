/**
 * Stills by way of the worker (pictures.worker.ts), and on the page where there is none, it does
 * not start, or it cannot do a picture.
 */
import { decodeBitmap, type Size } from './decode.ts'
import type { PictureAnswer, PictureAsk } from './pictures.worker.ts'

export type PictureLoader = (url: string, max: number, known?: Size) => Promise<ImageBitmap>

export const onPage: PictureLoader = async (url, max, known) => {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`)
  return decodeBitmap(await res.blob(), max, known)
}

interface Waiting {
  done: (b: ImageBitmap | Promise<ImageBitmap>) => void
  fail: (e: Error) => void
  page: () => void
}

/** Loads in `start()`'s worker, one for all; everything it leaves undone is done on the page. */
export function pictureLoader(start: () => Worker, page: PictureLoader = onPage): PictureLoader {
  const waiting = new Map<number, Waiting>()
  let worker: Worker | undefined
  let broken = false
  let next = 0
  const giveUp = (): void => {
    broken = true
    worker?.terminate()
    worker = undefined
    for (const w of waiting.values()) w.page()
    waiting.clear()
  }
  const begin = (): Worker | undefined => {
    if (broken || worker) return worker
    try {
      worker = start()
      worker.addEventListener('message', ({ data }: MessageEvent<PictureAnswer>) => {
        const w = waiting.get(data.id)
        waiting.delete(data.id)
        if ('bitmap' in data) {
          // Nobody waits any more: its memory goes at once.
          if (w) w.done(data.bitmap)
          else data.bitmap.close()
        } else if ('error' in data) w?.fail(new Error(data.error))
        else w?.page()
      })
      worker.addEventListener('error', giveUp)
      worker.addEventListener('messageerror', giveUp)
    } catch {
      broken = true
    }
    return worker
  }
  return (url, max, known) => {
    const w = begin()
    if (!w) return page(url, max, known)
    return new Promise((done, fail) => {
      const id = next++
      waiting.set(id, { done, fail, page: () => done(page(url, max, known)) })
      const ask: PictureAsk = { id, url, max, ...(known ? { known } : {}) }
      w.postMessage(ask)
    })
  }
}

let shared: PictureLoader | undefined
/** The one of this page. */
export const loadPicture: PictureLoader = (url, max, known) => {
  shared ??=
    typeof Worker === 'undefined'
      ? onPage
      : pictureLoader(
          () => new Worker(new URL('./pictures.worker.ts', import.meta.url), { type: 'module' }),
        )
  // An address without a host would be looked up from the worker's own file.
  return shared(new URL(url, location.href).href, max, known)
}
