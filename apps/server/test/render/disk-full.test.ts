/** A save that finds no room ends at once and says so in plain words. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExportSettings } from '@reelforge/core'
import type { ExportPayload } from '../../src/contracts.ts'
import type * as Ffmpeg from '../../src/render/ffmpeg.ts'
import { runExport } from '../../src/render/index.ts'
import { createEnv, fakeJob, mainClips, makeProject, type Env } from './harness.ts'

/** What FFmpeg was started for, and what it says each time. */
const ffmpeg = vi.hoisted(() => ({ encoders: [] as string[], says: '' }))
vi.mock('../../src/render/ffmpeg.ts', async (load) => {
  const real = await load<typeof Ffmpeg>()
  return {
    ...real,
    runFfmpeg: (o: Ffmpeg.RunFfmpegOptions) => {
      ffmpeg.encoders.push(o.args[o.args.indexOf('-c:v') + 1]!)
      return Promise.reject(new real.FfmpegError(1, ffmpeg.says))
    },
  }
})

let env: Env
beforeEach(async () => {
  ffmpeg.encoders = []
  env = await createEnv({ h264: 'h264_nvenc' })
  env.store.putAsset({
    ...{ id: 'solid', kind: 'video', name: 'a.mp4', size: 1, mime: 'video/mp4', createdAt: '' },
    ...{ width: 1080, height: 1920, fps: 30, duration: 3_000_000, hasAudio: false, hasVideo: true },
    colorTransfer: 'bt709',
  } as never)
})
afterEach(() => env.dispose())

const save = () => {
  const project = makeProject([
    { kind: 'main', clips: mainClips([{ assetId: 'solid', duration: 1_000_000 }]) },
  ])
  env.store.projects.set(project.id, project)
  const settings = ExportSettings.parse({ normalizeLoudness: false })
  return runExport(fakeJob<ExportPayload>(env, 'export', { projectId: project.id, settings }).ctx)
}

it('does not begin again with another encoder when the disk is full', async () => {
  ffmpeg.says = '[mp4 @ 0] av_interleaved_write_frame(): No space left on device'
  await expect(save()).rejects.toThrow('The disk of the computer is full.')
  expect(ffmpeg.encoders).toEqual(['h264_nvenc'])
})

it('begins again with the processor when the graphics chip refuses', async () => {
  ffmpeg.says = '[h264_nvenc @ 0] OpenEncodeSessionEx failed: out of memory (10)'
  await expect(save()).rejects.toThrow('ffmpeg failed')
  expect(ffmpeg.encoders).toEqual(['h264_nvenc', 'libx264'])
})
