/**
 * Share button state for a finished export. The share sheet only opens within a few seconds of
 * a tap (iOS), so the video has to be here first: small ones are fetched ahead when asked,
 * and a big one that outlives its tap leaves the button ready for a second, instant tap.
 */
import type { Job } from '@reelforge/core'
import { useEffect, useRef, useState } from 'react'
import { toast } from '@/components/Toast.tsx'
import { isAbortError } from '@/lib/backoff.ts'
import { keepAwake, letSleep } from '@/lib/keepAwake.ts'
import { canShareFiles, fetchExportFile, shareFile } from './share.ts'

/** Largest video fetched before the user asks for it. */
export const PREFETCH_MAX_BYTES = 64 * 1024 * 1024

const sizeOf = (job: Job): number => {
  const size = (job.result as { size?: unknown } | null | undefined)?.size
  return typeof size === 'number' ? size : Number.POSITIVE_INFINITY
}

export interface ShareExport {
  /** The video is being fetched after a tap. */
  busy: boolean
  /** The video is here but the tap that asked for it has expired: one more opens the sheet. */
  tapAgain: boolean
  share: () => void
}

/** `copy`: the name of the song to add in Instagram, on the clipboard when it opens. */
export const useShareExport = (
  job: Job,
  fileName: string,
  credits: string,
  { prefetch = false, copy }: { prefetch?: boolean; copy?: string | undefined } = {},
): ShareExport => {
  const [busy, setBusy] = useState(false)
  const [tapAgain, setTapAgain] = useState(false)
  const file = useRef<File | undefined>(undefined)
  const pending = useRef<Promise<File> | undefined>(undefined)
  const abort = useRef<AbortController | undefined>(undefined)
  const copied = useRef<string | undefined>(undefined)

  const load = (): Promise<File> => {
    if (pending.current) return pending.current
    const ac = new AbortController()
    abort.current = ac
    const got = fetchExportFile(job.id, fileName, ac.signal)
    pending.current = got
    got.then(
      (f) => {
        if (!ac.signal.aborted) file.current = f
      },
      () => {
        if (pending.current === got) pending.current = undefined
      },
    )
    return got
  }

  const ahead = prefetch && canShareFiles() && sizeOf(job) <= PREFETCH_MAX_BYTES
  useEffect(() => {
    // A failure here is silent: the tap tries again and reports it.
    if (ahead) load().catch(() => undefined)
    return () => {
      abort.current?.abort()
      abort.current = undefined
      pending.current = undefined
      file.current = undefined
    }
    // One export per mount.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, ahead])

  const open = async (f: File) => {
    const outcome = await shareFile(f, credits)
    setTapAgain(outcome === 'blocked')
  }
  const failed = (err: unknown) => {
    if (isAbortError(err)) return
    toast.error('Could not share', err instanceof Error ? err.message : undefined)
  }

  const share = () => {
    if (busy) return
    // In the tap itself, and once only: opening the sheet must not wait or fail for it.
    if (copy && copied.current !== copy) {
      copied.current = copy
      void navigator.clipboard?.writeText(copy).catch(() => undefined)
    }
    // Straight from the tap when the video is already here.
    if (file.current) {
      open(file.current).catch(failed)
      return
    }
    setBusy(true)
    const key = `share:${job.id}`
    keepAwake(key)
    load()
      .then(open)
      .catch(failed)
      .finally(() => {
        letSleep(key)
        setBusy(false)
      })
  }
  return { busy, tapAgain, share }
}
