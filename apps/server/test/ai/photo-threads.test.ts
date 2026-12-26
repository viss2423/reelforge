/** The models that read a photo run side by side: none keeps the processor busy while it waits. */
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { detectThings } from '../../src/ai/labels.ts'
import { look } from '../../src/ai/pictureRead.ts'
import { inferScene } from '../../src/ai/sceneHint.ts'
import { analyzeSubject } from '../../src/ai/subject.ts'
import { run } from '../../src/media/ffmpeg.ts'
import { realToolchain, tempDir } from '../helpers.ts'

const loaded = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../src/ai/session.ts', () => ({
  createSession: (model: string, options: { extra?: unknown }) => {
    loaded.set(model.replace(/^.*[\\/]/, ''), options.extra)
    return Promise.reject(new Error('not needed here'))
  },
}))

const tools = await realToolchain()
const { dir, cleanup } = await tempDir()
afterAll(cleanup)

it.skipIf(!tools)('no model of a new photo waits busily', async () => {
  const { ffmpeg } = tools!
  const at = (name: string) => path.join(dir, name)
  await run(ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=s=320x240',
    '-frames:v',
    '1',
    at('photo.png'),
  ])
  for (const model of ['face', 'saliency', 'objects']) await writeFile(at(model), '')
  await analyzeSubject({
    ffmpeg,
    file: at('photo.png'),
    faceModel: at('face'),
    saliencyModel: at('saliency'),
    objectModel: at('objects'),
    onFrame: async (frame) => {
      await inferScene(at('scene'), frame).catch(() => undefined)
      await look(at('picture'), frame).catch(() => undefined)
      await detectThings(at('objects'), frame).catch(() => undefined)
    },
  }).catch(() => undefined)
  const rests = { session: { intra_op: { allow_spinning: '0' } } }
  expect(Object.fromEntries(loaded)).toEqual({
    face: rests,
    saliency: rests,
    objects: rests,
    scene: rests,
    picture: rests,
  })
})
