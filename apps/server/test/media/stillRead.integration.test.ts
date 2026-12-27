/** A photo is read with one plain start, whatever the GPU can do for videos. */
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { run } from '../../src/ai/proc.ts'
import { streamFrames } from '../../src/ai/reframe/frames.ts'
import { run as ffmpeg } from '../../src/media/ffmpeg.ts'
import { realToolchain, tempDir } from '../helpers.ts'

vi.mock(import('../../src/ai/proc.ts'), { spy: true })

const tools = await realToolchain()
const { dir, cleanup } = await tempDir()
afterAll(cleanup)

it.skipIf(!tools)('is read in one start, without the video decoder of the GPU', async () => {
  const file = path.join(dir, 'a.jpg')
  const from = '-v error -f lavfi -i testsrc2=s=640x480 -frames:v 1 -update 1'.split(' ')
  await ffmpeg(tools!.ffmpeg, [...from, file])
  vi.mocked(run).mockClear()
  const seen: number[][] = []
  const { ffmpeg: bin, ffprobe } = tools!
  await streamFrames({
    ffmpeg: bin,
    ffprobe,
    file,
    fps: 0,
    width: 320,
    onFrame: (f) => void seen.push([f.width, f.height]),
  })
  expect(seen).toEqual([[320, 240]])
  expect(vi.mocked(run)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(run).mock.calls[0]![1]).not.toContain('-hwaccel')
})
