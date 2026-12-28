/**
 * The video of this reel, for whoever comes back to it: how far it is, and Save as soon as it is
 * there. One line under the top bar, gone after a change of the reel or once it was shown.
 */
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { setVideoSeen, wasVideoSeen } from '@/exports/seen.ts'
import { watchExport } from '@/exports/watch.ts'
import { formatEta } from '@/lib/format.ts'
import { useReelVideo } from './reelVideo.ts'

export function VideoBar({ onOpen }: { onOpen: () => void }) {
  const { job } = useReelVideo()
  const [closed, setClosed] = useState<string>()
  const running = job?.status === 'running' || job?.status === 'queued'
  const done = job?.status === 'done' && closed !== job.id && !wasVideoSeen(job.id)
  const show = running || done
  const id = show ? job.id : undefined
  // It is said here: no "Export ready" on top of it. (A failure is still told.)
  useEffect(() => (id ? watchExport(id, true) : undefined), [id])
  if (!show) return null
  const pct = Math.round(job.progress * 100)
  const detail = job.status === 'queued' ? 'Waiting to start' : `${pct}%`
  const left = job.status === 'running' ? formatEta(job.eta) : ''
  return (
    <div
      className="relative flex min-h-11 shrink-0 items-center gap-2 border-b border-line bg-surface py-1 pr-1.5 pl-4"
      data-testid="video-bar"
    >
      <span className="min-w-0 flex-1 truncate text-small" role="status">
        <span className="font-medium">{running ? 'Saving your video' : 'Your video is ready'}</span>
        {running && (
          <span className="text-muted tabular-nums">
            {` · ${[detail, left].filter(Boolean).join(' · ')}`}
          </span>
        )}
      </span>
      <Button size="sm" variant={running ? 'secondary' : 'primary'} onClick={onOpen}>
        {running ? 'Show' : 'Save video'}
      </Button>
      {running ? (
        <span
          role="progressbar"
          aria-label="Saving your video"
          aria-valuenow={pct}
          className="absolute inset-x-0 bottom-0 h-0.5 bg-surface-3"
        >
          <span
            className="block h-full origin-left bg-accent transition-transform duration-300"
            style={{ transform: `scaleX(${job.progress})` }}
          />
        </span>
      ) : (
        <IconButton
          size="sm"
          label="Not now"
          icon={<X size={16} />}
          onClick={() => {
            setVideoSeen(job.id)
            setClosed(job.id)
          }}
        />
      )}
    </div>
  )
}
