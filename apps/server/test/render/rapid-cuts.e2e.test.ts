import { expect, it } from 'vitest'
import { ExportSettings } from '@reelforge/core'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  mainClips,
  makeProject,
  probe,
  videoStream,
} from './harness.ts'

it.skipIf(!ffmpegAvailable())(
  'preserves every single-frame flash in a rapid cut export',
  async () => {
    const env = await createEnv()
    try {
      for (const id of ['white', 'black']) {
        await addFixture(env, {
          id,
          kind: 'image',
          name: id + '.png',
          args: ['-f', 'lavfi', '-i', 'color=c=' + id + ':s=90x160', '-frames:v', '1'],
          meta: { width: 90, height: 160, hasVideo: true },
        })
      }
      const clips = mainClips(
        ['white', 'black', 'white', 'black', 'white'].map((assetId, i) => ({
          assetId,
          type: 'image',
          duration: i === 4 ? 200_000 : 33_333,
        })),
      )
      const project = makeProject([{ kind: 'main', clips }])
      env.store.projects.set(project.id, project)
      const job = fakeJob(env, 'export', {
        projectId: project.id,
        settings: ExportSettings.parse({ resolution: '720p', quality: 'draft', fps: 30 }),
      })
      const { file } = await runExport(job.ctx)
      expect(Number(videoStream(await probe(file)).nb_frames)).toBe(10)
      const pixels = await ffmpeg([
        '-i',
        file,
        '-vf',
        'scale=1:1',
        '-pix_fmt',
        'gray',
        '-f',
        'rawvideo',
        'pipe:1',
      ])
      expect(Array.from(pixels, (p) => (p > 128 ? 1 : 0))).toEqual([1, 0, 1, 0, 1, 1, 1, 1, 1, 1])
    } finally {
      await env.dispose()
    }
  },
)
