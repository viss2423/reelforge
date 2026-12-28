/** Photos moved by the graphics chip: the same video, and one also where the chip fails. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExportSettings, type Project } from '@reelforge/core'
import type { ExportPayload } from '../../src/contracts.ts'
import { devicesIn, resetWarpsForTests, warpDevice } from '../../src/render/gpuWarp.ts'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  detectHwH264,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  mainClips,
  makeProject,
  probe,
  videoStream,
  type Env,
} from './harness.ts'

/** What the app is told instead of the device that was found. */
const told = vi.hoisted(() => ({ device: undefined as string | undefined }))
vi.mock('../../src/render/gpuWarp.ts', async (load) => {
  const real = await load<typeof import('../../src/render/gpuWarp.ts')>()
  return {
    ...real,
    warpDevice: (...a: Parameters<typeof real.warpDevice>) =>
      told.device === undefined ? real.warpDevice(...a) : Promise.resolve(told.device),
  }
})

const FRAMES = 45
const reel = (): Project =>
  makeProject([
    {
      kind: 'main',
      clips: mainClips([
        { type: 'image', assetId: 'photo', duration: 750_000, autoMotion: 'zoomIn' },
        { type: 'image', assetId: 'photo', duration: 750_000, autoMotion: 'panLeft' },
      ]),
    },
  ])

let env: Env
const save = async (project: Project) => {
  env.store.projects.set(project.id, project)
  const settings = ExportSettings.parse({ resolution: '1080p', quality: 'draft', fps: 30 })
  const job = fakeJob<ExportPayload>(env, 'export', { projectId: project.id, settings })
  return { ...(await runExport(job.ctx)), warnings: job.warnings }
}
beforeEach(async () => {
  resetWarpsForTests()
  if (!ffmpegAvailable()) return
  env = await createEnv({ h264: (await detectHwH264()) ?? 'h264_nvenc' })
  await addFixture(env, {
    id: 'photo',
    kind: 'image',
    name: 'photo.png',
    args: ['-f', 'lavfi', '-i', 'testsrc2=s=1500x2000', '-frames:v', '1'],
    meta: { width: 1500, height: 2000, hasVideo: true },
  })
})
afterEach(async () => {
  told.device = undefined
  resetWarpsForTests()
  await env?.dispose()
})

it('takes the chip whose encoder works, of several', () => {
  const said = `[OpenCL @ 000001e0] 0.0: Intel(R) OpenCL Graphics / Intel(R) Iris(R) Xe Graphics
[OpenCL @ 000001e0] 1.0: NVIDIA CUDA / NVIDIA GeForce RTX
[OpenCL @ 000001e0] More than one matching device found.`
  expect(devicesIn(said, 'h264_nvenc')).toEqual(['1.0', '0.0'])
  expect(devicesIn(said, 'h264_qsv')).toEqual(['0.0', '1.0'])
  expect(devicesIn('No matching devices found.', 'h264_amf')).toEqual([])
})

it.skipIf(!ffmpegAvailable())(
  'saves the video without the chip when that fails in the middle',
  { timeout: 120_000 },
  async () => {
    told.device = '9.9'
    const { file, warnings } = await save(reel())
    expect(Number(videoStream(await probe(file)).nb_frames)).toBe(FRAMES)
    // (The encoder was not what failed: it is tried again.)
    expect(JSON.stringify(warnings[0])).toMatch(/OpenCL|init_hw_device/i)
    // And the next save does not even try.
    told.device = undefined
    expect(await warpDevice(env.tools, env.paths.tmp, fakeJob(env, 'export', {}).ctx.log)).toBe(
      undefined,
    )
  },
)

it.skipIf(!ffmpegAvailable())(
  'gives the same picture as the processor',
  { timeout: 120_000 },
  async ({ skip }) => {
    const device = await warpDevice(env.tools, env.paths.tmp, fakeJob(env, 'export', {}).ctx.log)
    if (!device) skip('no graphics chip with OpenCL here')
    const pixels = async (file: string) =>
      ffmpeg(['-i', file, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'])
    const chip = await pixels((await save(reel())).file)
    told.device = ''
    const own = await pixels((await save(reel())).file)
    expect(chip.length).toBe(FRAMES * 1080 * 1920)
    expect(own.length).toBe(chip.length)
    let sum = 0
    for (let i = 0; i < own.length; i += 7) sum += Math.abs(own[i]! - chip[i]!)
    expect(sum / (own.length / 7)).toBeLessThan(0.1)
  },
)
