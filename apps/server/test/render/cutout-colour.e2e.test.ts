/** A cut-out keeps its shape whatever is done to its colours: no box around it. */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { ExportSettings } from '@reelforge/core'
import { runExport } from '../../src/render/index.ts'
import {
  addFixture,
  createEnv,
  cube,
  fakeJob,
  ffmpeg,
  ffmpegAvailable,
  mainClips,
  makeProject,
  writePack,
} from './harness.ts'

it.skipIf(!ffmpegAvailable()).each([
  ['contrast', 255, { adjustments: { contrast: 30 } }],
  ['grain and a dark edge', 255, { adjustments: { grain: 12, vignette: 18 } }],
  ['blur and sharpness', 255, { adjustments: { blur: 10, sharpen: 20 } }],
  ['a filter at full strength', 215, { filter: { ref: 'testpack/dim', intensity: 1 } }],
  ['a filter at part strength', 235, { filter: { ref: 'testpack/dim', intensity: 0.6 } }],
])('%s on a cut-out leaves what is around it', { timeout: 120_000 }, async (_name, most, look) => {
  const env = await createEnv()
  try {
    const shot = { width: 108, height: 192, hasVideo: true }
    await addFixture(env, {
      id: 'white',
      kind: 'image',
      name: 'white.png',
      args: ['-f', 'lavfi', '-i', 'color=c=white:s=108x192', '-frames:v', '1'],
      meta: shot,
    })
    await writePack(
      env,
      'testpack',
      { filters: [{ id: 'dim', name: 'Dim', lut: 'luts/dim.cube' }] },
      { 'luts/dim.cube': cube(5, (r, g, b) => [r * 0.8, g * 0.8, b * 0.8]) },
    )
    // (Marks the folder as the packs in use.)
    await writeFile(path.join(env.paths.packs, 'index.json'), '{}')
    // A red block in the middle, clear around it.
    await addFixture(env, {
      id: 'cut',
      kind: 'image',
      name: 'cut.png',
      args: '-f lavfi -i color=c=black@0:s=108x192,format=rgba -vf drawbox=x=34:y=66:w=40:h=60:color=red@1:t=fill:replace=1 -frames:v 1'.split(
        ' ',
      ),
      meta: shot,
    })
    const project = makeProject([
      { kind: 'main', clips: mainClips([{ assetId: 'white', type: 'image', duration: 300_000 }]) },
      {
        kind: 'overlay',
        clips: [{ id: 'c1', type: 'image', assetId: 'cut', start: 0, duration: 300_000, ...look }],
      },
    ])
    env.store.projects.set(project.id, project)
    const job = fakeJob(env, 'export', {
      projectId: project.id,
      settings: ExportSettings.parse({ resolution: '720p', quality: 'draft', fps: 30 }),
    })
    const { file } = await runExport(job.ctx)
    const raw = await ffmpeg(
      `-i|${file}|-vf|scale=9:16:flags=area|-frames:v|1|-pix_fmt|rgb24|-f|rawvideo|pipe:1`.split(
        '|',
      ),
    )
    const at = (x: number, y: number) => [...raw.subarray((y * 9 + x) * 3, (y * 9 + x) * 3 + 3)]
    for (const [x, y] of [
      [1, 1],
      [7, 1],
      [1, 14],
      [4, 2],
    ] as const)
      expect(Math.min(...at(x, y)), `${x},${y}`).toBeGreaterThan(225)
    const [red, green] = at(4, 8)
    expect(red! - green!).toBeGreaterThan(80)
    // …and the colours were changed: the filter was there.
    expect(red!).toBeLessThanOrEqual(most)
  } finally {
    await env.dispose()
  }
})
