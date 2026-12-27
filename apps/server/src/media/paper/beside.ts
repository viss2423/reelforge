/** The workers that make paper: two at most, gone when nothing was asked for a while. */
import { Worker } from 'node:worker_threads'
import type { Makers } from './pixels.worker.ts'

const MOST = 2
const REST_MS = 20_000

interface Waiting {
  ready: (w: Worker) => void
  failed: (err: unknown) => void
}
const free: { worker: Worker; end: NodeJS.Timeout }[] = []
const line: Waiting[] = []
let running = 0

const leave = (w: Worker): void => {
  const i = free.findIndex((f) => f.worker === w)
  if (i >= 0) clearTimeout(free.splice(i, 1)[0]!.end)
}

const start = (): Worker => {
  const w = new Worker(new URL('./pixels.worker.ts', import.meta.url))
  running++
  // One that breaks while it rests is only gone.
  w.on('error', () => undefined)
  w.once('exit', () => {
    running--
    leave(w)
    replace()
  })
  return w
}

/** The next in line gets a new worker in the place of one that is gone. */
const replace = (): void => {
  const next = line.shift()
  if (!next) return
  try {
    next.ready(start())
  } catch (err) {
    next.failed(err)
    replace()
  }
}

const take = async (): Promise<Worker> => {
  const f = free.pop()
  if (f) {
    clearTimeout(f.end)
    f.worker.ref()
    return f.worker
  }
  return running < MOST
    ? start()
    : new Promise((ready, failed) => void line.push({ ready, failed }))
}

const give = (worker: Worker): void => {
  const next = line.shift()
  if (next) return next.ready(worker)
  worker.unref()
  const rested = (): void => {
    leave(worker)
    void worker.terminate()
  }
  free.push({ worker, end: setTimeout(rested, REST_MS).unref() })
}

/** Makes one piece in a worker. It fails when the worker cannot start or does not finish. */
export const beside = async <K extends keyof Makers>(
  kind: K,
  ...args: Parameters<Makers[K]>
): Promise<ReturnType<Makers[K]>> => {
  const worker = await take()
  return new Promise((resolve, reject) => {
    const over = (): void => {
      worker.off('message', done)
      worker.off('error', broke)
      worker.off('exit', left)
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
    const left = (): void => broke(new Error('the worker stopped halfway'))
    worker.once('message', done)
    worker.once('exit', left)
    worker.once('error', broke)
    try {
      worker.postMessage({ kind, args })
    } catch (err) {
      over()
      give(worker)
      reject(err as Error)
    }
  })
}
