/** The app's look at the filmstrips (web autoedit/filmstrip.ts), without a page: FFmpeg shrinks them. */
import type { Asset } from '@reelforge/core'
import { readFile } from 'node:fs/promises'
import type { Footage } from '../../../web/src/headless.ts'
import type { DataPaths } from '../contracts.ts'
import { FFMPEG_BASE, run } from '../media/ffmpeg.ts'
import type { ThumbsIndex } from '../media/thumbnails.ts'
import { assetFile } from '../paths.ts'

const SIDE = 12
const BYTES = SIDE * SIDE * 4
const AT_ONCE = 3

export const sampleFilmstrips =
  (
    ffmpeg: string,
    paths: DataPaths,
    describeFrame: (rgba: Uint8ClampedArray, at: number) => Footage[string][number],
  ) =>
  async (media: Asset[], signal: AbortSignal, out: Footage = {}): Promise<Footage> => {
    const remaining = media.slice(0, 40)
    const worker = async () => {
      while (remaining.length && !signal.aborted) {
        const a = remaining.shift()!
        if (a.thumbnails === 'failed') continue
        try {
          const strip = a.thumbnails === 'ready' || a.kind !== 'image'
          const index =
            a.kind === 'image'
              ? undefined
              : (JSON.parse(
                  await readFile(assetFile(paths, a, 'thumbsIndex'), 'utf8'),
                ) as ThumbsIndex)
          const grid = index ? `untile=${index.columns}x${index.rows},` : ''
          const { stdout } = await run(
            ffmpeg,
            [
              ...FFMPEG_BASE,
              '-i',
              assetFile(paths, a, strip ? 'thumbs' : 'poster'),
              '-vf',
              `${grid}scale=${SIDE}:${SIDE}:flags=area`,
              '-f',
              'rawvideo',
              '-pix_fmt',
              'rgba',
              'pipe:1',
            ],
            { signal, captureStdout: true, timeoutMs: 10_000 },
          )
          const count = Math.min(index?.count ?? 1, Math.floor(stdout.length / BYTES))
          // One or two recordings are looked at more closely: a wide step misses whole scenes.
          const limit = media.length <= 2 ? Math.floor(108 / media.length) : 36
          const step = Math.max(1, Math.ceil(count / limit))
          const frames = []
          for (let i = 0; i < count; i += step)
            frames.push(
              describeFrame(
                new Uint8ClampedArray(stdout.subarray(i * BYTES, (i + 1) * BYTES)),
                i * (index?.interval ?? 0),
              ),
            )
          if (frames.length) out[a.id] = frames
        } catch {
          // Its thumbnail may still be on the way: the edit does without.
        }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker))
    return out
  }
