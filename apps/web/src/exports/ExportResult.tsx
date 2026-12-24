import type { Job } from '@reelforge/core'
import { Download, HardDriveDownload, Share2, X } from 'lucide-react'
import { useState } from 'react'
import { creditsCaption, exportCredits } from './credits.ts'
import { api } from '@/api/index.ts'
import { useCancelJob } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatEta } from '@/lib/format.ts'
import { canShareFiles, canStreamSave, exportFileName, saveExportToDisk } from './share.ts'
import { shareLabels } from './shareLabels.ts'
import { useShareExport } from './useShareExport.ts'

/** Download / Share / Save actions for a finished export. */
export function ExportActions({
  job,
  projectName,
}: {
  job: Job
  projectName?: string | undefined
}) {
  const [saving, setSaving] = useState(false)
  const name = exportFileName(projectName, job.id)
  const credits = creditsCaption(exportCredits(job.result))
  const share = canShareFiles()
  const save = canStreamSave()
  const sharing = useShareExport(job, name, credits)
  const labels = shareLabels(share, sharing.tapAgain)

  const saveToDisk = async () => {
    setSaving(true)
    try {
      if (await saveExportToDisk(job.id, name)) toast.success('Saved', name)
    } catch (err) {
      toast.error('Could not save', err instanceof Error ? err.message : undefined)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      {share && (
        <Button
          variant="primary"
          icon={<Share2 size={18} />}
          loading={sharing.busy}
          onClick={sharing.share}
          data-testid="export-share"
        >
          {labels.share}
        </Button>
      )}
      {credits && (
        <Button
          onClick={() =>
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(credits))
              .then(
                () => toast.success('Music credits copied'),
                () => toast.error('Copy the credits manually', credits),
              )
          }
        >
          Copy credits
        </Button>
      )}
      {save && (
        <Button
          icon={<HardDriveDownload size={18} />}
          loading={saving}
          onClick={() => void saveToDisk()}
        >
          Save to device
        </Button>
      )}
      <a
        href={api.exportFileUrl(job.id, true)}
        download={name}
        data-testid="export-download"
        className={cn(
          'pressable inline-flex h-11 items-center gap-2 rounded-xl px-4 font-semibold',
          share
            ? 'bg-surface-2 hover:bg-surface-3'
            : 'bg-accent text-accent-fg hover:bg-accent-hover',
        )}
      >
        <Download size={18} />
        {labels.download}
      </a>
    </div>
  )
}

/** Inline player for a finished export (streams via HTTP Range; metadata only until played). */
export function ExportPlayer({
  job,
  poster,
  className,
}: {
  job: Job
  /** Picture shown until it plays: without one an iPhone shows black. */
  poster?: string | undefined
  className?: string
}) {
  return (
    <video
      src={api.exportFileUrl(job.id)}
      poster={poster}
      controls
      playsInline
      preload="metadata"
      className={cn('aspect-[9/16] rounded-md bg-black object-contain', className)}
    />
  )
}

/** Live progress for a queued/running export, with cancel. */
export function ExportProgress({ job }: { job: Job }) {
  const cancel = useCancelJob()
  const queued = job.status === 'queued'
  return (
    <div className="flex items-center gap-3">
      <ProgressRing
        value={queued ? undefined : job.progress}
        size={48}
        label="Export progress"
        showLabel
        className="text-fg"
      />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{queued ? 'Waiting to start…' : 'Exporting…'}</p>
        <p className="truncate text-small text-muted tabular-nums">
          {[job.message, formatEta(job.eta)].filter(Boolean).join(' · ') || ' '}
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        icon={<X size={16} />}
        loading={cancel.isPending}
        onClick={() => cancel.mutate(job.id)}
      >
        Cancel
      </Button>
    </div>
  )
}
