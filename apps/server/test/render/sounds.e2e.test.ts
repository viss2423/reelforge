/** The sounds of Auto edit in the saved file: what is heard falls on the cut it belongs to. */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { mainTrackLayout, scoreReel, type Project } from '@reelforge/core'
import type { ExportPayload } from '../../src/contracts.ts'
import { ensureSoundKit } from '../../src/media/soundkit.ts'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  mainClips,
  makeProject,
  type Env,
} from './harness.ts'

const origin = { by: 'autoedit', run: 'r' } as const
const RATE = 48_000

/**
 * What is heard as the moment of the sound nearest to `at`. Something struck: when it first has
 * 95 % of its full loudness, however long it rings on. Something that swells (a strip that
 * slides, a whip): its crest, over 50 ms, for it is noise and loudest here and there by chance.
 */
const heardNear = (pcm: Float32Array, at: number, swells: boolean) => {
  const over = swells ? 50 : 10
  const levels = Array.from({ length: 201 }, (_, k) => {
    const from = Math.round(((at / 1000 - 100 + k - over / 2) * RATE) / 1000)
    const n = (over * RATE) / 1000
    let sum = 0
    for (let i = Math.max(0, from); i < from + n; i++) sum += (pcm[i] ?? 0) ** 2
    return Math.sqrt(sum / n)
  })
  const level = Math.max(...levels)
  return { off: levels.findIndex((v) => v >= level * (swells ? 1 : 0.95)) - 100, level }
}

let env: Env | undefined
beforeAll(async () => {
  if (!ffmpegAvailable()) return
  env = await createEnv()
  await addFixture(env, {
    id: 'photo',
    kind: 'image',
    name: 'photo.png',
    args: ['-f', 'lavfi', '-i', 'color=c=gray:s=360x640', '-frames:v', '1'],
    meta: { width: 360, height: 640, hasAudio: false, hasVideo: false },
  })
  await ensureSoundKit(env.paths, env.store, () => undefined)
}, 60_000)
afterAll(() => env?.dispose())

/** Photos of `each` µs with a layer of these kinds over them in turn; the last one is bare. */
const reel = (count: number, each: number, kinds: readonly string[], whip?: number): Project =>
  makeProject([
    {
      kind: 'main',
      clips: mainClips(
        Array.from({ length: count }, (_, i) => ({
          type: 'image',
          assetId: 'photo',
          duration: i === count - 1 ? Math.max(each, 1_200_000) : each,
          ...(i === whip ? { transitionIn: { type: 'whip', duration: 260_000 } } : {}),
        })),
      ),
    },
    {
      kind: 'overlay',
      clips: Array.from({ length: (whip ?? count - 1) - 1 }, (_, i) => ({
        id: `o${i}`,
        type: 'image',
        assetId: 'photo',
        start: (i + 1) * each,
        duration: each,
        name: `Auto edit · ${kinds[i % kinds.length]}`,
        origin,
      })),
    },
  ])

it.skipIf(!ffmpegAvailable()).each([
  ['every effect', reel(9, 1_200_000, ['Film strip', 'Film strip', 'Next subject', 'Next subject', 'Contact sheet'], 7), [0, 1, 5, 6]], // prettier-ignore
  ['27 photos in quick cuts', reel(27, 350_000, ['Next subject']), []],
])(
  '%s: heard within 20 ms of its cut',
  { timeout: 120_000 },
  async (_, project, swells: number[]) => {
    const assets = Object.fromEntries(env!.store.listAssets().map((a) => [a.id, a]))
    scoreReel(project, assets, { origin })
    env!.store.projects.set(project.id, project)
    const job = fakeJob<ExportPayload>(env!, 'export', {
      projectId: project.id,
      settings: {
        resolution: '720p',
        quality: 'draft',
        encoder: 'cpu',
      } as ExportPayload['settings'],
    })
    const { file } = await runExport(job.ctx)
    const raw = await ffmpeg(['-i', file, '-map', '0:a', '-ac', '1', '-ar', `${RATE}`, '-f', 'f32le', '-']) // prettier-ignore
    const pcm = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2)

    // Where two pictures overlap, the cut is the middle of it.
    const cuts = mainTrackLayout(project)
      .slice(1)
      .map(
        (e) => e.start + ('transitionIn' in e.clip ? (e.clip.transitionIn?.duration ?? 0) / 2 : 0),
      )
    const heard = cuts.map((t, i) => heardNear(pcm, t, swells.includes(i)))
    const off = heard.map((h) => h.off)
    console.info(`[sounds e2e] heard after its cut (ms): ${off.join(' ')}`)
    for (const h of heard) expect(h.level).toBeGreaterThan(0.005)
    expect(off.filter((ms) => Math.abs(ms) > 20)).toEqual([])
  },
)
