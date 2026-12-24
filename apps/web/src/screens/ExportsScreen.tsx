import type { Job } from '@reelforge/core'
import { ArrowUpRight, ChevronDown, CircleAlert, CloudOff, Film } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api/index.ts'
import { useJobs, useProjects, selectExports } from '@/api/queries.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { ExportActions, ExportPlayer, ExportProgress } from '@/exports/ExportResult.tsx'
import { cn } from '@/lib/cn.ts'
import { formatBytes, formatDuration, formatRelative } from '@/lib/format.ts'
import { AppFrame } from './AppFrame.tsx'

/** Every export job on the host, newest first, with live progress and playback. */
export function ExportsScreen() {
  const jobs = useJobs(selectExports)
  const projects = useProjects()
  const projectOf = (id: string | undefined) => projects.data?.find((p) => p.id === id)
  // Only one inline player at a time: video elements are expensive on phones.
  const [open, setOpen] = useState<string | null>(null)
  const firstDone = jobs.data?.find((j) => j.status === 'done')?.id ?? null
  const expanded = open ?? firstDone

  return (
    <AppFrame title="Exports">
      <div className="mx-auto mt-2 max-w-3xl">
        {jobs.isPending ? (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[88px] w-full rounded-card" />
            ))}
          </div>
        ) : jobs.isError ? (
          <EmptyState
            tone="danger"
            icon={<CloudOff />}
            title="Couldn't load exports"
            description={jobs.error.message}
            action={<Button onClick={() => void jobs.refetch()}>Try again</Button>}
          />
        ) : jobs.data.length === 0 ? (
          <EmptyState
            icon={<Film size={28} />}
            title="No exports yet"
            description="Export a reel from the editor to watch it here or save it to this device."
            action={
              <Link
                to="/"
                className="pressable inline-flex h-11 items-center rounded-md bg-accent px-5 font-semibold text-accent-fg hover:bg-accent-hover"
              >
                Browse projects
              </Link>
            }
          />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="exports">
            {jobs.data.map((j) => (
              <ExportRow
                key={j.id}
                job={j}
                project={projectOf(j.projectId)}
                expanded={expanded === j.id}
                onToggle={() => setOpen(expanded === j.id ? '' : j.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </AppFrame>
  )
}

const STATUS_LABEL: Record<Job['status'], string> = {
  queued: 'Waiting',
  running: 'Exporting',
  done: 'Ready',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

/** Size and length of a finished export (the render result), when the host reported them. */
const outputInfo = (job: Job): { size?: number; duration?: number } => {
  const r = job.result as { size?: unknown; duration?: unknown } | null | undefined
  return {
    ...(typeof r?.size === 'number' ? { size: r.size } : {}),
    ...(typeof r?.duration === 'number' ? { duration: r.duration } : {}),
  }
}

function Thumb({ project }: { project: ProjectSummary | undefined }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="relative block aspect-[9/16] w-11 shrink-0 overflow-hidden rounded-md bg-surface-2">
      {project?.thumbAssetId && !failed ? (
        <img
          src={api.posterUrl(project.thumbAssetId)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Film size={18} aria-hidden className="absolute inset-0 m-auto text-subtle" />
      )}
    </span>
  )
}

function ExportRow({
  job,
  project,
  expanded,
  onToggle,
}: {
  job: Job
  project: ProjectSummary | undefined
  expanded: boolean
  onToggle: () => void
}) {
  const active = job.status === 'queued' || job.status === 'running'
  const done = job.status === 'done'
  const { size, duration } = outputInfo(job)
  const meta = [
    done ? null : STATUS_LABEL[job.status],
    done && duration ? formatDuration(duration) : null,
    done && size ? formatBytes(size) : null,
    formatRelative(job.finishedAt ?? job.createdAt),
  ].filter(Boolean)
  return (
    <li
      className="min-w-0 overflow-hidden rounded-lg border border-line bg-surface"
      data-status={job.status}
    >
      <button
        type="button"
        onClick={onToggle}
        disabled={!done}
        aria-expanded={done ? expanded : undefined}
        className="flex w-full items-center gap-3 p-3 text-left enabled:hover:bg-surface-2 sm:gap-4 sm:pr-4"
      >
        <Thumb project={project} />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-semibold [overflow-wrap:anywhere]">
            {project?.name ?? 'Deleted project'}
          </span>
          <span
            className={cn(
              'mt-1 block text-small tabular-nums',
              job.status === 'failed' ? 'text-danger' : 'text-muted',
            )}
          >
            {meta.join(' · ')}
          </span>
        </span>
        {done && (
          <ChevronDown
            size={18}
            aria-hidden
            className={cn(
              'mr-1 shrink-0 text-muted transition-transform duration-200',
              expanded && 'rotate-180',
            )}
          />
        )}
      </button>
      {active && (
        <div className="px-4 pb-4">
          <ExportProgress job={job} />
        </div>
      )}
      {job.status === 'failed' && job.error && (
        <p className="flex gap-2 px-4 pb-3 text-small text-danger">
          <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">{job.error}</span>
        </p>
      )}
      {done && expanded && (
        <div className="animate-rise flex flex-col gap-4 border-t border-line p-3 sm:flex-row sm:items-center sm:gap-6 sm:p-5">
          <ExportPlayer
            job={job}
            poster={project?.thumbAssetId ? api.posterUrl(project.thumbAssetId) : undefined}
            className="mx-auto h-[56dvh] sm:mx-0 sm:h-auto sm:w-56 sm:shrink-0"
          />
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
            <ExportActions job={job} projectName={project?.name} />
            {project && (
              <Link
                to={`/p/${project.id}`}
                className="pressable inline-flex min-h-11 items-center gap-1.5 text-small font-medium text-accent-text hover:underline"
              >
                Open project <ArrowUpRight size={16} aria-hidden />
              </Link>
            )}
          </div>
        </div>
      )}
    </li>
  )
}
