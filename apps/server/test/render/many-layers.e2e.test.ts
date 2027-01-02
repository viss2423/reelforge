/** Collages: many short layers are rendered side by side and joined, frame for frame the same reel. */
import { expect, it } from 'vitest'
import { z } from 'zod'
import { assembleAutoEdit, createProject, ExportSettings } from '@reelforge/core'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  FFPROBE,
  mainClips,
  makeProject,
  probe,
  run,
  videoStream,
} from './harness.ts'

const CUT = 300_000
const CUTS = 8
const FPS = 30
const FRAMES = (CUT * CUTS * FPS) / 1e6

it.skipIf(!ffmpegAvailable())(
  'joins stretches of a collage without a lost, doubled or late frame',
  { timeout: 120_000 },
  async () => {
    const env = await createEnv()
    try {
      const picture = (id: string, color: string, size: string, meta: object) =>
        addFixture(env, {
          id,
          kind: 'image',
          name: `${id}.png`,
          args: ['-f', 'lavfi', '-i', `color=c=${color}:s=${size}`, '-frames:v', '1'],
          meta: { hasVideo: true, ...meta },
        })
      await picture('photo', 'red', '108x192', { width: 108, height: 192 })
      await picture('dark', 'black', '108x192', {
        width: 108,
        height: 192,
        paper: { as: 'sheet' },
      })
      await picture('light', 'gray', '108x192', {
        width: 108,
        height: 192,
        paper: { as: 'sheet' },
      })
      await picture('bar', 'white', '20x192', { width: 20, height: 192 })
      const each = <T>(of: (i: number) => T): T[] => Array.from({ length: CUTS }, (_, i) => of(i))
      const layer = (i: number, assetId: string, over: object = {}) => ({
        id: `${assetId}${i}`,
        type: 'image',
        assetId,
        start: i * CUT,
        duration: CUT,
        fit: 'cover',
        ...over,
      })
      const project = makeProject([
        {
          kind: 'main',
          clips: mainClips(each(() => ({ assetId: 'photo', type: 'image', duration: CUT }))),
        },
        { kind: 'overlay', clips: each((i) => layer(i, i % 2 ? 'light' : 'dark')) },
        {
          kind: 'overlay',
          // Upright, then lying for the last 100 ms before each cut.
          clips: each((i) =>
            layer(i, 'bar', {
              fit: 'contain',
              transform: {
                rotation: {
                  value: 0,
                  keyframes: [
                    { t: 0, value: 0, easing: 'hold' },
                    { t: 200_000, value: 90, easing: 'hold' },
                  ],
                },
              },
            }),
          ),
        },
      ])
      env.store.projects.set(project.id, project)
      const job = fakeJob(env, 'export', {
        projectId: project.id,
        settings: ExportSettings.parse({ resolution: '720p', quality: 'draft', fps: FPS }),
      })
      const { file, layered } = await runExport(job.ctx)
      expect(layered).toBe(true)
      // There is always time told, and never none while there is work.
      const told = job.progress.filter((x) => x.p < 0.98).map((x) => x.eta ?? 0)
      expect(Math.min(...told)).toBeGreaterThanOrEqual(1_000_000)
      expect(Number(videoStream(await probe(file)).nb_frames)).toBe(FRAMES)
      const shown = job.progress.map((x) => x.p)
      expect(shown).toEqual(shown.toSorted((a, b) => a - b))

      const size = [9, 16] as const
      const raw = await ffmpeg(
        `-i|${file}|-vf|scale=${size.join(':')}:flags=area|-pix_fmt|rgb24|-f|rawvideo|pipe:1`.split(
          '|',
        ),
      )
      const at = (frame: number, x: number, y: number) => {
        const p = (frame * size[0] * size[1] + y * size[0] + x) * 3
        return [raw[p]!, raw[p + 1]!, raw[p + 2]!] as const
      }
      const wrong: string[] = []
      for (let f = 0; f < FRAMES; f++) {
        const [cut, into] = [Math.floor(f / 9), f % 9]
        const lies = into >= 6
        const [r, g] = at(f, 0, 0)
        const paper = cut % 2 ? r > 90 && r < 170 : r < 40
        if (!paper || Math.abs(r - g) > 20) wrong.push(`${f}: paper ${r} ${g}`)
        // The bar reaches the top edge when it stands, the left edge when it lies.
        if (at(f, 4, 0)[0] > 200 === lies) wrong.push(`${f}: top ${at(f, 4, 0)[0]}`)
        if (at(f, 0, 8)[0] > 180 !== lies) wrong.push(`${f}: side ${at(f, 0, 8)[0]}`)
      }
      expect(wrong).toEqual([])
    } finally {
      await env.dispose()
    }
  },
)

it.skipIf(!ffmpegAvailable())(
  'keeps every frame on time in a five second contact sheet',
  { timeout: 120_000 },
  async () => {
    const env = await createEnv()
    try {
      const photo = (id: string, width: number, height: number) =>
        addFixture(env, {
          id,
          kind: 'image',
          name: id + '.png',
          args: ['-f', 'lavfi', '-i', `testsrc2=s=${width}x${height}`, '-frames:v', '1'],
          meta: { hasVideo: true, width, height },
        })
      const tall = await photo('tall', 180, 320)
      const wide = await photo('wide', 320, 180)
      const p = createProject({ name: 'Dense' })
      const moments = Array.from({ length: 100 }, (_, i) => ({
        assetId: (i % 3 ? tall : wide).id,
        start: 0,
        end: 2_000_000,
      }))
      assembleAutoEdit(
        p,
        { moments, creative: { style: 'natural', seed: 1, target: 5_000_000 } },
        { tall, wide },
      )
      env.store.projects.set(p.id, p)
      const settings = ExportSettings.parse({
        resolution: '720p',
        quality: 'draft',
        fps: FPS,
        normalizeLoudness: false,
      })
      const job = fakeJob(env, 'export', { projectId: p.id, settings })
      const { file, layered } = await runExport(job.ctx)
      expect(layered).toBe(true)
      // Check every timestamp. The frame count alone can hide drift at a join.
      const out = await run(FFPROBE, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=pts_time',
        '-of',
        'json',
        file,
      ])
      const timing = z.object({ frames: z.array(z.object({ pts_time: z.coerce.number() })) })
      const { frames } = timing.parse(JSON.parse(out.toString('utf8')))
      expect(frames).toHaveLength(5 * FPS)
      frames.forEach((frame, i) => expect(frame.pts_time).toBeCloseTo(i / FPS, 5))
    } finally {
      await env.dispose()
    }
  },
)
