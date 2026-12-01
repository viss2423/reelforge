/**
 * Clean-voice worker: the whole DeepFilterNet3 pipeline (STFT, features, the three graphs,
 * deep filter, overlap-add) off the main thread, so the server stays responsive.
 *
 * Protocol (parent → worker): `{ type: 'init', model, threads, attenLimitDb? }`, then
 * `{ type: 'samples', data }`… and `{ type: 'end' }` (48 kHz mono float32).
 * (worker → parent): `{ type: 'pcm', data }` (enhanced, in order) … `{ type: 'done' }` |
 * `{ type: 'error', message }`.
 */
import { parentPort } from 'node:worker_threads'
import { releaseIdleSessions } from '../onnx.ts'
import { DfnStream } from './dfn.ts'
import { withDfn, type DfnModel } from './infer.ts'

export type DenoiseWorkerIn =
  | { type: 'init'; model: DfnModel; threads: number; attenLimitDb?: number }
  | { type: 'samples'; data: Float32Array }
  | { type: 'end' }
export type DenoiseWorkerOut =
  { type: 'pcm'; data: Float32Array } | { type: 'done' } | { type: 'error'; message: string }

const port = parentPort
if (!port) throw new Error('denoise/worker.ts must run in a worker thread')

const queue: DenoiseWorkerIn[] = []
let wake: (() => void) | undefined
port.on('message', (msg: DenoiseWorkerIn) => {
  queue.push(msg)
  wake?.()
  wake = undefined
})
const next = async (): Promise<DenoiseWorkerIn> => {
  while (!queue.length) await new Promise<void>((r) => (wake = r))
  return queue.shift()!
}
const send = (data: Float32Array): void => {
  if (!data.length) return
  const out: DenoiseWorkerOut = { type: 'pcm', data }
  port.postMessage(out, [data.buffer as ArrayBuffer])
}

const main = async (): Promise<void> => {
  const init = await next()
  if (init.type !== 'init') throw new Error('denoise worker: expected init')
  await withDfn(init.model, init.threads, async (infer) => {
    const stream = new DfnStream(
      infer,
      init.attenLimitDb !== undefined ? { attenLimitDb: init.attenLimitDb } : {},
    )
    for (;;) {
      const msg = await next()
      if (msg.type === 'samples') send(await stream.push(msg.data))
      else if (msg.type === 'end') {
        send(await stream.finish())
        return
      }
    }
  })
  releaseIdleSessions()
  const done: DenoiseWorkerOut = { type: 'done' }
  port.postMessage(done)
}

main().catch((err: unknown) => {
  const out: DenoiseWorkerOut = {
    type: 'error',
    message: err instanceof Error ? err.message : String(err),
  }
  port.postMessage(out)
})
