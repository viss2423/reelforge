/**
 * Share button state for a finished export. The share sheet only opens within a few seconds of
 * a tap (iOS), so the video has to be here first: see video.ts. One that outlives its tap leaves
 * the button ready for a second, instant tap.
 */
import type { Job } from '@reelforge/core'
import { useRef, useState } from 'react'
import { toast } from '@/components/Toast.tsx'
import { isAbortError } from '@/lib/backoff.ts'
import { setVideoSeen } from './seen.ts'
import { shareFile } from './share.ts'
import { getVideo, useExportVideo, type ExportVideo } from './video.ts'

export interface ShareExport {
  /** The video as far as it is here. */
  video: ExportVideo
  /** It was asked for, and is still on its way. */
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
  const copied = useRef<string | undefined>(undefined)
  const video = useExportVideo(job, prefetch)

  const open = async (file: Blob) => {
    const outcome = await shareFile(new File([file], fileName, { type: 'video/mp4' }), credits)
    setTapAgain(outcome === 'blocked')
  }
  const failed = (err: unknown) => {
    if (isAbortError(err)) return
    toast.error('Could not share', err instanceof Error ? err.message : undefined)
  }

  const share = () => {
    if (busy) return
    setVideoSeen(job.id)
    // In the tap itself, and once only: opening the sheet must not wait or fail for it.
    if (copy && copied.current !== copy) {
      copied.current = copy
      void navigator.clipboard?.writeText(copy).catch(() => undefined)
    }
    // Straight from the tap when the video is already here.
    if (video.file) {
      open(video.file).catch(failed)
      return
    }
    setBusy(true)
    getVideo(job.id)
      .then(open)
      .catch(failed)
      .finally(() => setBusy(false))
  }
  return { video, busy, tapAgain, share }
}
