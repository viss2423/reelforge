/**
 * Fetches and decodes stills beside the page. On the page itself the pieces of the download and
 * the finished bitmap cost the player about 35 ms at a cut (a phone's 4x slower processor), just
 * when it needs the time for the next picture.
 */
import { decodeBitmap, type Size } from './decode.ts'

export interface PictureAsk {
  id: number
  url: string
  max: number
  known?: Size
}
export type PictureAnswer =
  | { id: number; bitmap: ImageBitmap }
  | { id: number; error: string }
  /** This browser cannot do it here: the page has to. */
  | { id: number; cannot: true }

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<PictureAsk>) => void) | null
  postMessage: (m: PictureAnswer, transfer?: Transferable[]) => void
}

scope.onmessage = ({ data }) => {
  const { id, url, max, known } = data
  if (typeof createImageBitmap !== 'function') return scope.postMessage({ id, cannot: true })
  void fetchPicture(url)
    .then(async (blob) => {
      try {
        return await decodeBitmap(blob, max, known)
      } catch {
        // Not every browser decodes everything here that it decodes on the page.
        return undefined
      }
    })
    .then(
      (bitmap) =>
        bitmap
          ? scope.postMessage({ id, bitmap }, [bitmap])
          : scope.postMessage({ id, cannot: true }),
      (e: unknown) => scope.postMessage({ id, error: e instanceof Error ? e.message : String(e) }),
    )
}

async function fetchPicture(url: string): Promise<Blob> {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`)
  return res.blob()
}
