/** A save that finds no room ends at once and says so in plain words. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assetFile } from '../../src/paths.ts'
import { Asset, ExportSettings } from '@reelforge/core'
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
      if (ffmpeg.says === 'ENOSPC')
        return Promise.reject(Object.assign(new Error('write failed'), { code: 'ENOSPC' }))
      if (ffmpeg.says.startsWith('stalled'))
        return Promise.reject(new real.FfmpegStalledError(ffmpeg.says))
      return Promise.reject(new real.FfmpegError(1, ffmpeg.says))
    },
  }
})

let env: Env
beforeEach(async () => {
  ffmpeg.encoders = []
  env = await createEnv({ h264: 'h264_nvenc' })
  env.tools.swEncoders = { h264: 'libx264' }
  const asset = Asset.parse({
    id: 'solid',
    kind: 'video',
    name: 'a.mp4',
    size: 1,
    mime: 'video/mp4',
    createdAt: '',
    width: 1080,
    height: 1920,
    fps: 30,
    duration: 3_000_000,
    hasAudio: false,
    hasVideo: true,
    colorTransfer: 'bt709',
  })
  const file = assetFile(env.paths, asset, 'original')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, 'x')
  env.store.putAsset(asset)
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

it.each([
  '[mp4 @ 0] av_interleaved_write_frame(): No space left on device',
  'stalled after No space left on device',
  'ENOSPC',
])('stops after one attempt and explains a full disk (%s)', async (message) => {
  ffmpeg.says = message
  await expect.soft(save()).rejects.toThrow('The computer is out of disk space.')
  expect(ffmpeg.encoders).toEqual(['h264_nvenc'])
})

it('begins again with the processor when the graphics chip refuses', async () => {
  ffmpeg.says = '[h264_nvenc @ 0] OpenEncodeSessionEx failed: out of memory (10)'
  await expect(save()).rejects.toThrow('ffmpeg failed')
  expect(ffmpeg.encoders).toEqual(['h264_nvenc', 'libx264'])
})
