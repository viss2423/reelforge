import type { Asset } from '@reelforge/core'
import { api } from '@/api/index.ts'
import type { ThumbsIndex } from '../../../timeline/media.ts'
import { describeFrame, type Footage } from './visual.ts'

/** Best effort, bounded preview reads in parallel with speech, music and rank.
 * No full video decoding and no requests for originals. */
export async function sampleFilmstrips(
  media: Asset[],
  signal: AbortSignal,
  out: Footage = {},
): Promise<Footage> {
  if (typeof createImageBitmap !== 'function') return out
  const remaining = media.slice(0, 40)
  async function worker() {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 12
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    while (remaining.length && !signal.aborted) {
      const a = remaining.shift()!
      if (a.thumbnails === 'failed') continue
      try {
        const [sprite, index] = await Promise.all([
          fetch(api.thumbsUrl(a.id), { signal, credentials: 'include' }),
          a.kind === 'image'
            ? undefined
            : api.request<ThumbsIndex>(
                'GET',
                '/api/assets/' + encodeURIComponent(a.id) + '/thumbs.json',
                { signal },
              ),
        ])
        // Fresh uploads can have a poster before the filmstrip has landed.
        const res =
          !sprite.ok && a.kind === 'image' && a.thumbnails === 'pending'
            ? await fetch(api.posterUrl(a.id), { signal, credentials: 'include' })
            : sprite
        if (!res.ok) continue
        const bitmap = await createImageBitmap(await res.blob())
        try {
          if (signal.aborted) break
          // On long recordings, a uniform 36-frame strip can miss entire
          // selected scenes. Spend up to three strips' work across 1–2 files.
          const limit = media.length <= 2 ? Math.floor(108 / media.length) : 36
          const step = Math.max(1, Math.ceil((index?.count ?? 1) / limit))
          const frames = []
          for (let j = 0; j < (index?.count ?? 1); j += step) {
            const w = index?.tileWidth ?? bitmap.width,
              h = index?.tileHeight ?? bitmap.height,
              cols = index?.columns ?? 1
            ctx.drawImage(bitmap, (j % cols) * w, Math.floor(j / cols) * h, w, h, 0, 0, 12, 12)
            frames.push(
              describeFrame(ctx.getImageData(0, 0, 12, 12).data, j * (index?.interval ?? 0)),
            )
          }
          out[a.id] = frames
        } finally {
          bitmap.close()
        }
      } catch {
        /* A thumbnail may still be rendering on the host. */
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return out
}
