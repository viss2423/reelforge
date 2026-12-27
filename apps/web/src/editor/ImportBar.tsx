/**
 * Clips on their way into this reel: how many are in, and what to do about the ones that did
 * not make it. One line under the top bar, gone when there is nothing to say.
 */
import { CircleAlert, RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { FileButton } from '@/components/FileButton.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { goOnWithout, sendMissing } from './panels/ai/autoedit/host.ts'
import { settleLostClips, useLostClips } from '@/state/imports.ts'
import { useReel } from '@/state/reels.ts'
import { useProjectId } from '@/state/selectors.ts'
import {
  dismissUpload,
  enqueueUploads,
  retryUpload,
  useUploads,
  type UploadTask,
} from '@/state/uploads.ts'

const clips = (n: number): string => (n === 1 ? '1 clip' : `${n} clips`)

/** The reel's own uploads that are not placed yet. */
const underWay = (t: UploadTask): boolean =>
  !t.inserted &&
  (t.status === 'queued' ||
    t.status === 'uploading' ||
    (t.status === 'done' && t.slot === undefined))

const forReel = (t: UploadTask): boolean => t.addToTimeline || t.slot !== undefined

/** True while picked clips are still on their way into the project. */
export const useImporting = (projectId: string | undefined): boolean =>
  useUploads((s) => s.tasks.some((t) => forReel(t) && t.projectId === projectId && underWay(t)))

export function ImportBar() {
  const projectId = useProjectId()
  const reel = useReel(projectId)
  const mine = useUploads((s) => s.tasks).filter((t) => forReel(t) && t.projectId === projectId)
  // Places in a reel of the host, also one made without them, that nothing here sends a file for.
  const places = (reel?.clips?.missing ?? []).filter(
    (slot) => !mine.some((t) => t.slot === slot && t.status !== 'cancelled'),
  )
  const lost = useLostClips(projectId) + places.length
  const open = mine.filter(underWay)
  const failed = mine.filter((t) => t.status === 'error')
  if (!projectId || (open.length === 0 && failed.length === 0 && lost === 0)) return null

  const row =
    'flex min-h-11 shrink-0 items-center gap-2 border-b border-line bg-surface py-1 pr-1.5 pl-4'
  // The picture says it for a reel that waits for them, and the last one may be in already.
  const said = (t: UploadTask): boolean =>
    t.slot !== undefined &&
    (reel?.state === 'waiting' ||
      (reel?.state !== 'cancelled' && !reel?.clips?.missing.includes(t.slot)))
  if (open.some(said)) return null
  if (open.length > 0) {
    // Everything picked together with what is still on its way.
    const batches = new Set(open.map((t) => t.batchId))
    const all = mine.filter((t) => batches.has(t.batchId) && t.status !== 'cancelled')
    const size = all.reduce((sum, t) => sum + t.size, 0)
    const sent = all.reduce((sum, t) => sum + Math.min(t.loaded, t.size), 0)
    const done = all.filter(
      (t) => t.inserted || (t.slot !== undefined && t.status === 'done'),
    ).length
    return (
      <div className={row + ' relative'} data-testid="import-bar">
        <span className="min-w-0 flex-1 truncate text-small" role="status">
          <span className="font-medium">Adding your clips</span>
          <span className="text-muted tabular-nums">{` · ${done} of ${all.length}`}</span>
        </span>
        <span
          role="progressbar"
          aria-label="Adding your clips"
          aria-valuenow={size ? Math.round((sent / size) * 100) : 0}
          className="absolute inset-x-0 bottom-0 h-0.5 bg-surface-3"
        >
          <span
            className="block h-full origin-left bg-accent transition-transform duration-300"
            style={{ transform: `scaleX(${size ? sent / size : 0})` }}
          />
        </span>
      </div>
    )
  }

  const again = failed.filter((t) => t.retryable)
  return (
    <div className={row} role="alert" data-testid="import-bar">
      <CircleAlert size={18} aria-hidden className="shrink-0 text-danger" />
      <span className="min-w-0 flex-1 text-small leading-tight font-medium">
        {clips(failed.length + lost)} did not arrive
      </span>
      {lost > 0 ? (
        <FileButton
          label="Add the missing clips again"
          testId="import-again"
          className="h-11 shrink-0 rounded-md bg-accent px-3 text-small font-medium text-accent-fg"
          onFiles={(files) => {
            if (places.length)
              void sendMissing(projectId, places, files).catch((err: unknown) =>
                toast.error('Could not add them', err instanceof Error ? err.message : undefined),
              )
            else {
              enqueueUploads(files, { projectId, addToTimeline: true })
              settleLostClips(projectId)
            }
            for (const t of again) retryUpload(t.id)
          }}
        >
          Add again
        </FileButton>
      ) : again.length > 0 ? (
        <Button
          size="sm"
          variant="primary"
          icon={<RotateCcw size={14} />}
          onClick={() => {
            for (const t of again) retryUpload(t.id)
          }}
        >
          Retry
        </Button>
      ) : null}
      <IconButton
        size="sm"
        label="Go on without them"
        icon={<X size={16} />}
        onClick={() => {
          for (const t of failed) dismissUpload(t.id)
          settleLostClips(projectId)
          if (reel?.clips?.missing.length) goOnWithout(projectId)
        }}
      />
    </div>
  )
}
