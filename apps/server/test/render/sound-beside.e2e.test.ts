/** Reels of many layers: their sound is measured while the pictures are made, not before. */
import { ExportSettings } from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ffmpeg from '../../src/render/ffmpeg.ts'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  type Env,
  fakeJob,
  ffmpegAvailable,
  integratedLoudness,
  mainClips,
  makeProject,
} from './harness.ts'

type Run = (typeof ffmpeg)['runFfmpeg']
/** What runs, in the order it starts and ends; `change` may answer instead of FFmpeg. */
const seen = vi.hoisted(() => ({
  log: [] as string[],
  change: undefined as undefined | ((kind: string, run: () => unknown) => unknown),
}))
vi.mock('../../src/render/ffmpeg.ts', async (load) => {
  const real = await load<typeof ffmpeg>()
  const runFfmpeg: Run = async (o) => {
    const kind = o.args.some((a) => a.endsWith('loudness.txt'))
      ? 'loudness'
      : o.args.some((a) => /piece-\d+\.mp4$/.test(a))
        ? 'picture'
        : 'other'
    const run = () => real.runFfmpeg(o)
    seen.log.push(`${kind} starts`)
    try {
      return (await (seen.change ? seen.change(kind, run) : run())) as Awaited<ReturnType<Run>>
    } finally {
      seen.log.push(`${kind} ends`)
    }
  }
  return { ...real, runFfmpeg }
})

let env: Env
beforeEach(async () => {
  seen.log.length = 0
  seen.change = undefined
  env = await createEnv()
})
afterEach(() => env.dispose())

const S = 1_000_000
const collage = async () => {
  for (const [id, color] of [
    ['photo', 'red'],
    ['paper', 'gray'],
  ] as const)
    await addFixture(env, {
      id,
      kind: 'image',
      name: `${id}.png`,
      args: ['-f', 'lavfi', '-i', `color=c=${color}:s=108x192`, '-frames:v', '1'],
      meta: { hasVideo: true, width: 108, height: 192 },
    })
  await addFixture(env, {
    id: 'music',
    kind: 'audio',
    name: 'music.wav',
    args: ['-f', 'lavfi', '-i', 'sine=f=440:d=4', '-ac', '2'],
    meta: { hasAudio: true, duration: 4 * S },
  })
  const each = [0, 1, 2, 3]
  const project = makeProject([
    {
      kind: 'main',
      clips: mainClips(each.map(() => ({ assetId: 'photo', type: 'image', duration: S }))),
    },
    ...[0, 1].map((n) => ({
      kind: 'overlay' as const,
      clips: each.map((i) => ({
        id: `p${n}${i}`,
        type: 'image',
        assetId: 'paper',
        start: i * S,
        duration: S,
      })),
    })),
    {
      kind: 'audio',
      clips: [
        {
          id: 'a',
          type: 'audio',
          assetId: 'music',
          start: 0,
          duration: 4 * S,
          audio: { volume: 0.2 },
        },
      ],
    },
  ])
  env.store.projects.set(project.id, project)
  return fakeJob(env, 'export', {
    projectId: project.id,
    settings: ExportSettings.parse({ resolution: '720p', quality: 'draft', loudnessTarget: -14 }),
  })
}

it.skipIf(!ffmpegAvailable())('is as loud as asked, and measured beside the pictures', async () => {
  // It takes longer than all pictures: adding the sound waits for it.
  const pictures: unknown[] = []
  seen.change = async (kind, run) => {
    const done = run()
    if (kind === 'picture') pictures.push(done)
    if (kind === 'loudness') {
      await vi.waitUntil(() => pictures.length > 1, 10_000)
      await Promise.all(pictures)
    }
    return done
  }
  const job = await collage()
  const { file, layered } = await runExport(job.ctx)
  expect(layered).toBe(true)
  expect(seen.log.indexOf('loudness ends')).toBeGreaterThan(seen.log.indexOf('picture ends'))
  const lufs = await integratedLoudness(file)
  expect(lufs).toBeGreaterThan(-15.5)
  expect(lufs).toBeLessThan(-12.5)
  const shown = job.progress.map((x) => x.p)
  expect(shown).toEqual(shown.toSorted((a, b) => a - b))
})

it.skipIf(!ffmpegAvailable())('fails when the sound cannot be measured', async () => {
  seen.change = (kind, run) => {
    if (kind === 'loudness') throw new Error('no sound')
    return run()
  }
  await expect(runExport((await collage()).ctx)).rejects.toThrow('no sound')
  // Nothing goes on by itself.
  const count = (what: string) => seen.log.filter((x) => x.endsWith(what)).length
  expect(count('starts')).toBe(count('ends'))
})

it.skipIf(!ffmpegAvailable())('stops measuring when the pictures fail', async () => {
  let started: () => void
  const measuring = new Promise<void>((r) => (started = r))
  seen.change = async (kind, run) => {
    if (kind === 'loudness') started()
    if (kind !== 'picture') return run()
    await measuring
    throw new Error('no picture')
  }
  await expect(runExport((await collage()).ctx)).rejects.toThrow('no picture')
  expect(seen.log).toContain('loudness ends')
})
