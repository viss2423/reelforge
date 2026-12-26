/** The workers that make paper: two at most, gone when nothing was asked for a while. */
import { Worker } from 'node:worker_threads'
import type { Makers } from './pixels.worker.ts'

const MOST = 2
const REST_MS = 20_000

const free: { worker: Worker; end: NodeJS.Timeout }[] = []
const line: ((w: Worker) => void)[] = []
let running = 0

const start = (): Worker => {
  running++
  const w = new Worker(new URL('./pixels.worker.ts', import.meta.url))
  w.once('exit', () => {
    running--
    const i = free.findIndex((f) => f.worker === w)
    if (i >= 0) clearTimeout(free.splice(i, 1)[0]!.end)
    // One that broke leaves its place to a new one.
    if (line.length && running < MOST) line.shift()!(start())
  })
  return w
}

const take = async (): Promise<Worker> => {
  const f = free.pop()
  if (f) {
    clearTimeout(f.end)
    f.worker.ref()
    return f.worker
  }
  return running < MOST ? start() : new Promise((resolve) => line.push(resolve))
}

const give = (worker: Worker): void => {
  const next = line.shift()
  if (next) return next(worker)
  worker.unref()
  free.push({ worker, end: setTimeout(() => void worker.terminate(), REST_MS).unref() })
}

export const beside = async <K extends keyof Makers>(
  kind: K,
  ...args: Parameters<Makers[K]>
): Promise<ReturnType<Makers[K]>> => {
  const worker = await take()
  return new Promise((resolve, reject) => {
    const over = (): void => {
      worker.off('message', done)
      worker.off('error', broke)
    }
    const done = ({ made }: { made: ReturnType<Makers[K]> }): void => {
      over()
      give(worker)
      resolve(made)
    }
    const broke = (err: unknown): void => {
      over()
      reject(err as Error)
    }
    worker.once('message', done)
    worker.once('error', broke)
    worker.postMessage({ kind, args })
  })
}
