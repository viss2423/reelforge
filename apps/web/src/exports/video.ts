/**
 * The finished video on this phone. It is fetched once, as soon as it is made, and then both
 * played and shared from here: a share sheet needs the whole file at the moment of the tap, and
 * playing 20 Mbit/s over the internet stutters.
 *
 * A phone that locks or changes networks breaks a transfer. It goes on where it stopped, for as
 * long as somebody looks at it. One video at a time, let go some minutes after the last look.
 */
import type { Job } from '@reelforge/core'
import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api } from '@/api/index.ts'
import { isAbortError } from '@/lib/backoff.ts'
import { keepAwake, letSleep } from '@/lib/keepAwake.ts'
import { canShareFiles } from './share.ts'

/** Largest video fetched before the user asks for it. */
export const PREFETCH_MAX_BYTES = 64 * 1024 * 1024
/** Handed over to the browser in parts of this size, which need not stay in the page's memory. */
const PART_BYTES = 4 * 1024 * 1024
/** A transfer that brings nothing for this long is given up and begun again where it stopped. */
const SILENT_MS = 15_000
/** Said long before that: a number that stands still looks broken. */
const SAY_MS = 3_500
const AGAIN_MS = [500, 1000, 2000, 4000, 8000]
const KEEP_MS = 5 * 60_000

export interface ExportVideo {
  jobId?: string
  /** 0..1 */
  part: number
  /** No connection at the moment: it goes on by itself. */
  waiting?: boolean
  file?: Blob
  /** To play it from. */
  url?: string
  error?: string
  /** Another video took its place: this one is streamed, and fetched again after a tap. */
  lost?: boolean
}

const NONE: ExportVideo = { part: 0 }
const LOST: ExportVideo = { part: 0, lost: true }
export const videoStore = createStore<ExportVideo>()(() => NONE)

class NoVideoError extends Error {}

const sizeOf = (job: Job): number => {
  const size = (job.result as { size?: unknown } | null | undefined)?.size
  return typeof size === 'number' ? size : Number.POSITIVE_INFINITY
}

/** Whether it comes by itself: on phones, unless it is very large. */
export const comesAhead = (job: Job): boolean =>
  canShareFiles() && sizeOf(job) <= PREFETCH_MAX_BYTES

/** Until the time is up, or the phone is back online or awake. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('online', done)
      document.removeEventListener('visibilitychange', done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    window.addEventListener('online', done)
    document.addEventListener('visibilitychange', done)
    signal.addEventListener('abort', done)
  })

const fetchVideo = async (
  jobId: string,
  signal: AbortSignal,
  tell: (part: number, waiting: boolean) => void,
): Promise<Blob> => {
  const parts: Blob[] = []
  let loose: Uint8Array<ArrayBuffer>[] = []
  let looseBytes = 0
  let got = 0
  let total: number | undefined
  let etag: string | null = null
  let failed = 0
  const pack = () => {
    if (looseBytes) parts.push(new Blob(loose))
    loose = []
    looseBytes = 0
  }
  const reset = () => {
    parts.length = loose.length = looseBytes = got = 0
    total = undefined
    etag = null
  }
  /** One try, from what is here on. */
  const read = async (stop: AbortController): Promise<void> => {
    const part = () => (total ? Math.min(1, got / total) : 0)
    let quiet: ReturnType<typeof setTimeout> | undefined
    let say: ReturnType<typeof setTimeout> | undefined
    const still = () => {
      clearTimeout(quiet)
      clearTimeout(say)
    }
    const alive = () => {
      still()
      quiet = setTimeout(() => stop.abort(), SILENT_MS)
      say = setTimeout(() => tell(part(), true), SAY_MS)
    }
    alive()
    try {
      const res = await fetch(api.exportFileUrl(jobId), {
        credentials: 'include',
        headers: {
          ...api.authHeaders(),
          ...(got ? { range: `bytes=${got}-`, ...(etag ? { 'if-range': etag } : {}) } : {}),
        },
        signal: stop.signal,
      })
      if (!res.ok) {
        const passing = res.status >= 500 || res.status === 408 || res.status === 429
        throw new (passing ? Error : NoVideoError)(`Download failed (${res.status})`)
      }
      const tag = res.headers.get('etag')
      const length = Number(res.headers.get('content-length') ?? Number.NaN)
      let endAt: number | undefined
      if (res.status === 206) {
        // Content-Length describes just this response. Only Content-Range says how big
        // the video is and whether the next bytes actually belong after the ones we have.
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(res.headers.get('content-range') ?? '')
        const size = Number(range?.[3])
        endAt = Number(range?.[2]) + 1
        if (
          !range ||
          Number(range[1]) !== got ||
          endAt <= got ||
          endAt > size ||
          (Number.isFinite(length) && length !== endAt - got) ||
          (total !== undefined && size !== total) ||
          (etag && tag && etag !== tag)
        ) {
          stop.abort()
          reset()
          throw new Error('Unexpected video range')
        }
        total = size
        etag = tag ?? etag
      } else {
        // A replacement file, or a server that ignored the range.
        reset()
        etag = tag
        if (Number.isFinite(length)) total = length
        endAt = total
      }
      const reader = res.body!.getReader()
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other by nature
        const { done, value } = await reader.read()
        if (done) break
        alive()
        failed = 0
        if (endAt !== undefined && got + value.byteLength > endAt) {
          stop.abort()
          reset()
          throw new Error('Video exceeded its range')
        }
        loose.push(value)
        looseBytes += value.byteLength
        got += value.byteLength
        if (looseBytes >= PART_BYTES) pack()
        tell(part(), false)
      }
      if (endAt !== undefined && got < endAt) throw new Error('Ended early')
    } finally {
      still()
    }
  }
  const whole = (): Blob => {
    pack()
    return new Blob(parts, { type: 'video/mp4' })
  }
  for (;;) {
    const stop = new AbortController()
    const end = () => stop.abort()
    signal.addEventListener('abort', end)
    try {
      // oxlint-disable-next-line no-await-in-loop -- a try after the other
      await read(stop)
      signal.throwIfAborted()
      // A complete range can still leave more to fetch. Continue without a retry delay.
      if (total !== undefined && got < total) continue
      return whole()
    } catch (err) {
      signal.throwIfAborted()
      // Everything is here, only the end was not said: there is nothing left to ask for.
      if (total !== undefined && got > 0 && got >= total) return whole()
      if (err instanceof NoVideoError) throw err
      if (failed++ > 0) tell(total ? got / total : 0, true)
      // oxlint-disable-next-line no-await-in-loop -- (as above)
      await pause(AGAIN_MS[Math.min(failed, AGAIN_MS.length) - 1]!, signal)
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', end)
    }
  }
}

let abort: AbortController | undefined
let coming: Promise<Blob> | undefined
let looking = 0
let later: ReturnType<typeof setTimeout> | undefined

const drop = () => {
  clearTimeout(later)
  abort?.abort()
  abort = coming = undefined
  const { url } = videoStore.getState()
  videoStore.setState(NONE, true)
  if (url) URL.revokeObjectURL(url)
}

const dropLater = () => {
  clearTimeout(later)
  later = setTimeout(drop, KEEP_MS)
}

/** The video of this export: here already, on its way, or fetched from now on. */
export const getVideo = (jobId: string): Promise<Blob> => {
  if (coming && videoStore.getState().jobId === jobId) return coming
  drop()
  const ac = (abort = new AbortController())
  videoStore.setState({ jobId, part: 0 }, true)
  const key = `video:${jobId}`
  const tell = (part: number, waiting: boolean) => {
    const was = videoStore.getState()
    if (ac.signal.aborted) return
    if (was.waiting === waiting && Math.floor(was.part * 100) === Math.floor(part * 100)) return
    // The screen stays on while it moves.
    if (!waiting) keepAwake(key)
    videoStore.setState({ part, waiting })
  }
  const got = fetchVideo(jobId, ac.signal, tell)
  coming = got
  got
    .then(
      (file) => {
        if (ac.signal.aborted) return
        videoStore.setState({ part: 1, waiting: false, file, url: URL.createObjectURL(file) })
      },
      (err: unknown) => {
        if (coming === got) coming = undefined
        if (isAbortError(err) || ac.signal.aborted) return
        videoStore.setState({ waiting: false, error: String((err as Error).message) })
      },
    )
    .finally(() => letSleep(key))
  if (!looking) dropLater()
  return got
}

/** As soon as it is made, also when its sheet was closed meanwhile; not in place of another. */
export const fetchAhead = (job: Job): void => {
  if (comesAhead(job) && !looking) getVideo(job.id).catch(() => undefined)
}

/** `ahead`: do not wait for a tap. */
export const useExportVideo = (job: Job, ahead: boolean): ExportVideo => {
  const now = ahead && comesAhead(job)
  useEffect(() => {
    looking++
    clearTimeout(later)
    // A failure here is silent: the tap tries again and reports it.
    if (now) getVideo(job.id).catch(() => undefined)
    return () => {
      if (--looking === 0) dropLater()
    }
  }, [job.id, now])
  const video = useStore(videoStore, (v) => (v.jobId === job.id ? v : NONE))
  // Its own place was seen once, and now somebody else has it.
  const [had, setHad] = useState<string>()
  if (video.jobId && had !== video.jobId) setHad(video.jobId)
  return !video.jobId && had === job.id ? LOST : video
}
