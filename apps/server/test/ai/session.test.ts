/** AI models run off the server's thread: the app answers while one loads and works. */
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import { describe, expect, it } from 'vitest'
import { createSession } from '../../src/ai/session.ts'
import { findParakeet, warmParakeet } from '../../src/ai/transcribe/parakeet.ts'
import { releaseIdleSessions } from '../../src/ai/onnx.ts'
import { recent } from '../../src/http/routes/system.ts'
import { DATA_DIR } from './helpers.ts'

const YUNET = path.join(DATA_DIR, 'models', 'face', 'yunet.onnx')

/** The longest time the event loop stood still while `work` ran (ms). */
const longestFreeze = async (work: () => Promise<unknown>): Promise<number> => {
  let last = performance.now()
  let worst = 0
  const tick = () => {
    const now = performance.now()
    worst = Math.max(worst, now - last)
    last = now
  }
  const timer = setInterval(tick, 5)
  try {
    await work()
    tick()
  } finally {
    clearInterval(timer)
  }
  return worst
}

it('rejects a model that cannot be loaded', async () => {
  await expect(createSession('no-such-model.onnx', {})).rejects.toThrow(/no-such-model|exist|File/i)
})

describe.skipIf(!existsSync(YUNET))('a model on its own thread', () => {
  it('gives the same numbers as the runtime itself', async () => {
    const mine = await createSession(YUNET, {})
    const own = await ort.InferenceSession.create(YUNET, {})
    expect(mine.inputNames).toEqual(own.inputNames)
    expect(mine.outputNames).toEqual(own.outputNames)
    const data = Float32Array.from({ length: 3 * 320 * 320 }, (_, i) => i % 255)
    const feeds = { [own.inputNames[0]!]: new ort.Tensor('float32', data, [1, 3, 320, 320]) }
    const [a, b] = await Promise.all([mine.run(feeds), own.run(feeds)])
    const name = own.outputNames[0]!
    expect(a[name]!.dims).toEqual(b[name]!.dims)
    expect(a[name]!.data).toEqual(b[name]!.data)
    await mine.release()
    await expect(mine.run(feeds)).rejects.toThrow('closed')
  })
})

const parakeet = findParakeet(path.join(DATA_DIR, 'models'))
it.skipIf(!parakeet)(
  'loads the big speech model without freezing the app',
  { timeout: 240_000 },
  async () => {
    const froze = await longestFreeze(() => warmParakeet(parakeet!))
    releaseIdleSessions()
    // It was 25 s on the server's thread; a busy computer may still hiccup.
    expect(froze).toBeLessThan(2_000)
  },
)

it('answers from the last result while it asks again', async () => {
  let n = 0
  const ask = recent(async () => ++n, 0)
  expect(await ask()).toBe(1)
  await new Promise((r) => setTimeout(r, 5))
  expect(await ask()).toBe(1)
  expect(await ask()).toBe(2)
})
