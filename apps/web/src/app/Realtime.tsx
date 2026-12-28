import type { Job } from '@reelforge/core'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { events } from '@/api/index.ts'
import {
  applyServerEvent,
  patchAssets,
  qk,
  refetchAfterReconnect,
  refetchOnWake,
  upsertById,
} from '@/api/queries.ts'
import { toast } from '@/components/Toast.tsx'
import { isExportWatched, wasExportWatched } from '@/exports/watch.ts'
import { onOpenFromNotification } from '@/lib/notification.ts'
import { afterUpload, onAssetUploaded } from '@/state/uploads.ts'
import { wantsPush } from './pushFlag.ts'

/**
 * Connects the realtime socket for the signed-in app and folds every server event into
 * the query cache, so screens never poll. Renders nothing. The open editor's asset map follows
 * in editor/session.ts: the editor's code (and the project model) is not part of the start.
 */
export function Realtime() {
  const qc = useQueryClient()
  const navigate = useNavigate()

  useEffect(() => {
    events.start()
    const offAny = events.onAny((e) => {
      if (e.type === 'job' && e.job.kind === 'export')
        notifyExport(qc, e.job, () => void navigate('/exports'))
      applyServerEvent(qc, e)
    })
    const offAsk = events.on('ask', ({ projectId }) => {
      // Seen here already: no notification.
      if (document.visibilityState === 'visible' && location.pathname === `/p/${projectId}`)
        events.say({ type: 'showing', projectId })
    })
    const offOpen = onOpenFromNotification((path) => void navigate(path))
    if (wantsPush()) void import('./push.ts').then((m) => m.keepPush()).catch(() => undefined)
    const offReconnect = events.onReconnect((silent) => refetchAfterReconnect(qc, silent))
    const offWake = events.onWake(() => refetchOnWake(qc))
    const offUploaded = onAssetUploaded((asset) => {
      patchAssets(qc, (l) =>
        upsertById(
          l,
          afterUpload(
            l.find((a) => a.id === asset.id),
            asset,
          ),
        ),
      )
    })
    return () => {
      offAny()
      offAsk()
      offOpen()
      offReconnect()
      offWake()
      offUploaded()
      events.stop()
    }
  }, [qc, navigate])

  return null
}

/** Toasts once when an export finishes or fails (compares with the cached job state). */
const notifyExport = (qc: ReturnType<typeof useQueryClient>, job: Job, open: () => void): void => {
  const prev = qc.getQueryData<Job[]>(qk.jobs)?.find((j) => j.id === job.id)
  if (prev?.status === job.status) return
  if (job.status === 'done' && wasExportWatched(job.id))
    void import('@/exports/video.ts').then((m) => m.fetchAhead(job)).catch(() => undefined)
  // The open Export dialog already shows this job's result (and a toast would cover it).
  if (isExportWatched(job.id, job.status === 'failed')) return
  if (job.status === 'done') {
    toast('Export ready', { tone: 'success', action: { label: 'View', onClick: open } })
  } else if (job.status === 'failed') {
    toast.error('Export failed', job.error)
  }
}
