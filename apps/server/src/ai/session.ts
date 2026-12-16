/**
 * onnxruntime sessions that never hold up the server. The runtime loads a model and runs it
 * on the calling thread: a speech model took the whole app away for half a minute while it
 * loaded. So every model lives on a thread of its own (session.worker.ts) and this module
 * hands out a stand-in with the same `run`. On a worker thread (beats, Clean voice) there is
 * nothing to protect and the session is the runtime's own.
 */
import { isMainThread, Worker } from 'node:worker_threads'
import * as ort from 'onnxruntime-node'

/** The part of `ort.InferenceSession` the AI modules use. */
export interface Session {
  readonly inputNames: readonly string[]
  readonly outputNames: readonly string[]
  readonly inputMetadata: readonly ort.InferenceSession.ValueMetadata[]
  run(feeds: Readonly<Record<string, ort.Tensor>>): Promise<Record<string, ort.Tensor>>
  release(): Promise<void>
}

/** A tensor as it crosses threads. */
export interface PlainTensor {
  type: ort.Tensor.Type
  data: ort.Tensor.DataType
  dims: readonly number[]
}

export type SessionRequest =
  { id: number; do: 'run'; feeds: Record<string, PlainTensor> } | { id: number; do: 'release' }
export type SessionReply =
  | ({ id: 0 } & Pick<Session, 'inputNames' | 'outputNames' | 'inputMetadata'>)
  | { id: number; result?: Record<string, PlainTensor>; error?: string }

export const plain = (tensors: Readonly<Record<string, ort.Tensor>>): Record<string, PlainTensor> =>
  Object.fromEntries(
    Object.entries(tensors).map(([k, t]) => [k, { type: t.type, data: t.data, dims: t.dims }]),
  )

export const tensors = (from: Readonly<Record<string, PlainTensor>>): Record<string, ort.Tensor> =>
  Object.fromEntries(
    Object.entries(from).map(([k, t]) => [k, new ort.Tensor(t.type, t.data, t.dims)]),
  )

const onThread = (model: string, options: ort.InferenceSession.SessionOptions): Promise<Session> =>
  new Promise((ready, failed) => {
    const worker = new Worker(new URL('./session.worker.ts', import.meta.url), {
      workerData: { model, options },
    })
    const waiting = new Map<
      number,
      { resolve: (r: Record<string, PlainTensor>) => void; reject: (e: Error) => void }
    >()
    let next = 1
    let gone: Error | undefined
    const ask = (m: { do: 'run'; feeds: Record<string, PlainTensor> } | { do: 'release' }) =>
      new Promise<Record<string, PlainTensor>>((resolve, reject) => {
        if (gone) return reject(gone)
        const id = next++
        waiting.set(id, { resolve, reject })
        // Only work in progress keeps the process alive.
        worker.ref()
        worker.postMessage({ ...m, id } satisfies SessionRequest)
      })
    const end = (err: Error) => {
      gone ??= err
      failed(gone)
      for (const w of waiting.values()) w.reject(gone)
      waiting.clear()
    }
    worker.on('error', end)
    worker.on('exit', () => end(new Error('The AI model was closed')))
    worker.on('message', (m: SessionReply) => {
      if ('inputNames' in m) {
        worker.unref()
        ready({
          inputNames: m.inputNames,
          outputNames: m.outputNames,
          inputMetadata: m.inputMetadata,
          run: async (feeds) => tensors(await ask({ do: 'run', feeds: plain(feeds) })),
          release: async () => {
            await ask({ do: 'release' })
          },
        })
        return
      }
      const w = waiting.get(m.id)
      waiting.delete(m.id)
      if (!waiting.size) worker.unref()
      if (m.error !== undefined) w?.reject(new Error(m.error))
      else w?.resolve(m.result ?? {})
    })
  })

/** Loads a model; rejects when it cannot be loaded with these options. */
export const createSession = (
  model: string,
  options: ort.InferenceSession.SessionOptions,
): Promise<Session> =>
  isMainThread ? onThread(model, options) : ort.InferenceSession.create(model, options)
