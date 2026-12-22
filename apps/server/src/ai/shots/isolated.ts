import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { killTree } from '../../media/kill.ts'
import { CancelledError, throwIfAborted } from '../proc.ts'
import type { ShotDetection, ShotDetectOptions } from './transnet.ts'

export type ShotRequest = Pick<ShotDetectOptions, 'file' | 'ffmpeg' | 'model' | 'fps' | 'threshold'>
export type ShotReply = { time: number } | { result: ShotDetection } | { error: string }
export class ShotProcessError extends Error {}

/** Native DirectML initialization can terminate the entire Node process even
 * inside a worker thread. Keep the GPU lease in the server and the driver in a
 * single-use child. Only timestamps cross the pipe, never video frames. */
export function isolatedShots(o: ShotDetectOptions): Promise<ShotDetection> {
  throwIfAborted(o.signal)
  const worker = spawn(
    process.execPath,
    [fileURLToPath(new URL('./transnet.child.ts', import.meta.url))],
    {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  )
  return new Promise((resolve, reject) => {
    let result: ShotDetection | undefined
    let error: Error | undefined
    let reap: ReturnType<typeof setTimeout> | undefined
    const ensureExit = () => {
      if (reap) return
      // Windows taskkill can itself stall or exit unsuccessfully. Do not
      // leave the single-use decoder holding its GPU lease indefinitely.
      reap = setTimeout(() => {
        if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL')
      }, 2000)
      reap.unref()
    }
    const stop = () => {
      if (reap) return
      killTree(worker)
      ensureExit()
    }
    // Bound unresponsive driver startup and stalls, not total recording length.
    const timer = setTimeout(stop, 30_000)
    o.signal?.addEventListener('abort', stop, { once: true })
    worker.on('message', (m: ShotReply) => {
      if ('time' in m) {
        timer.refresh()
        o.onTime?.(m.time)
        return
      }
      clearTimeout(timer)
      if ('error' in m) error = new Error(m.error)
      else result = m.result
      // The final message means FFmpeg and inference have finished. Allow
      // normal teardown, but don't wait on a stuck native provider destructor.
      ensureExit()
    })
    worker.on('error', (err) => {
      error = new ShotProcessError(err.message)
      stop()
    })
    worker.once('close', (code) => {
      clearTimeout(timer)
      clearTimeout(reap)
      o.signal?.removeEventListener('abort', stop)
      if (o.signal?.aborted) reject(new CancelledError())
      else if (error) reject(error)
      else if (!result)
        reject(new ShotProcessError('Shot process exited without a result (' + String(code) + ')'))
      else resolve(result)
    })
    worker.send({
      file: o.file,
      ffmpeg: o.ffmpeg,
      model: o.model,
      ...(o.fps !== undefined ? { fps: o.fps } : {}),
      ...(o.threshold !== undefined ? { threshold: o.threshold } : {}),
    } satisfies ShotRequest)
  })
}
