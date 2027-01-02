import type { ReelStatus } from '@reelforge/core'
import { Copy, CopyPlus, Ellipsis, Trash2 } from 'lucide-react'
import { lazy, Suspense, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '@/api/index.ts'
import { usePrepareEditor, useDeleteProject, useDuplicateProject } from '@/api/queries.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatAgo, formatDuration, formatRelative } from '@/lib/format.ts'
import { hasOpenImport } from '@/state/imports.ts'
import { onConnection, outOfReach } from '@/state/connection.ts'
import { timeLeft } from '@/state/reels.ts'
import { useUploads } from '@/state/uploads.ts'
import { Logo } from '../Logo.tsx'

const ignoreConnection = () => () => {}

const RemakeSheet = lazy(async () => ({
  default: (await import('@/editor/chat/RemakeSheet.tsx')).RemakeSheet,
}))

/** A reel that was left before it was done says so: opening it goes on with it. */
const useOwed = (id: string, reel?: ReelStatus): string | undefined => {
  const uploading = useUploads((s) => {
    const mine = s.tasks.filter(
      (t) => t.projectId === id && (t.addToTimeline || t.slot !== undefined),
    )
    const there = mine.filter((t) => t.status === 'done').length
    return mine.some((t) => t.status === 'queued' || t.status === 'uploading')
      ? reel
        ? `Keep the app open · ${there} of ${mine.length} sent`
        : `Adding ${there} of ${mine.length}`
      : undefined
  })
  if (uploading) return uploading
  if (reel?.state === 'working') return timeLeft(reel) ?? reel.message
  if (reel?.state === 'failed') return 'Not finished'
  return reel?.state === 'waiting' || hasOpenImport(id) ? 'Tap to finish' : undefined
}

/**
 * A project as its picture: the large one that starts Home, a tile of the grid (its name on it),
 * or a row of the list.
 */
export function ProjectCard({
  project,
  list = false,
  featured = false,
}: {
  project: ProjectSummary
  list?: boolean
  featured?: boolean
}) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  // A picture that was not there yet may be with the next save.
  const version = `${project.revision}:${project.coverAt ?? ''}`
  const [failed, setFailed] = useState<{ version: string; cover: boolean; poster: boolean }>()
  const bad = failed?.version === version ? failed : { version, cover: false, poster: false }
  const owes = useOwed(project.id, project.reel)
  const length = owes ?? (project.duration > 0 ? formatDuration(project.duration) : 'Empty')
  const [remake, setRemake] = useState(false)
  const [dropMedia, setDropMedia] = useState(false)
  const prepare = usePrepareEditor()
  const remove = useDeleteProject()
  const offline = useSyncExternalStore(confirm ? onConnection : ignoreConnection, outOfReach)
  const duplicate = useDuplicateProject()

  const cover = project.coverAt !== undefined && !bad.cover
  const firstClip = useUploads(
    (s) => s.tasks.find((t) => t.projectId === project.id && t.asset && !t.soundtrack)?.asset?.id,
  )
  const poster = bad.poster ? undefined : (project.thumbAssetId ?? firstClip)
  const picture =
    cover || poster ? (
      <img
        src={
          cover
            ? api.coverUrl(project.id, { thumb: true, v: project.coverAt! })
            : api.posterUrl(poster!)
        }
        alt=""
        loading={featured ? 'eager' : 'lazy'}
        fetchPriority={featured ? 'high' : 'auto'}
        decoding="async"
        onError={() => setFailed({ ...bad, [cover ? 'cover' : 'poster']: true })}
        className="absolute inset-0 size-full object-cover"
      />
    ) : (
      <span className="absolute inset-0 grid place-items-center text-subtle">
        <Logo className={featured ? 'h-14 w-auto' : list ? 'h-4 w-auto' : 'h-8 w-auto'} />
      </span>
    )
  const open = {
    to: `/p/${project.id}`,
    onClick: (e: MouseEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) prepare(project.id)
    },
  }

  return (
    <div
      className="group relative"
      data-testid="project-card"
      data-featured={featured || undefined}
      // On a picture everything is white, whatever the theme.
      data-theme={list ? undefined : 'dark'}
    >
      {list ? (
        <Link {...open} className="flex items-center gap-4 py-2 pr-12 hover:bg-surface-2 sm:pr-16">
          <span className="relative h-16 w-13 shrink-0 overflow-hidden bg-surface-2">
            {picture}
          </span>
          <span className="min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,1fr)_5rem_8rem] sm:items-center sm:gap-4">
            <span className="block truncate font-semibold" title={project.name}>
              {project.name}
            </span>
            <span className="hidden text-right text-small text-muted tabular-nums sm:block">
              {length}
            </span>
            <span
              className="block truncate text-small text-muted tabular-nums sm:text-right"
              title={formatRelative(project.updatedAt)}
            >
              <span className="sm:hidden">{length} · </span>
              {formatAgo(project.updatedAt)}
            </span>
          </span>
        </Link>
      ) : (
        <div
          className={cn(
            'relative overflow-hidden bg-surface-2 text-fg',
            featured
              ? // As tall as leaves the next row whole above the dock and the tabs.
                'h-[max(calc(var(--rf-app-h,100dvh)*0.45),calc(var(--rf-app-h,100dvh)-62.5vw-7.3125rem-var(--rf-bar-bottom)))] md:h-[min(52dvh,30rem)] short-wide:h-56'
              : 'aspect-[4/5]',
          )}
        >
          {picture}
          <span
            aria-hidden
            className={cn(
              'absolute inset-x-0 bottom-0 bg-linear-to-t from-black/75 to-transparent',
              featured ? 'h-1/2' : 'h-2/5',
            )}
          />
          {featured && (
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-36 bg-linear-to-b from-black/55 to-transparent md:hidden"
            />
          )}
          <Link
            {...open}
            title={`${project.name}, ${formatAgo(project.updatedAt)}`}
            className={cn(
              'absolute inset-x-0 bottom-0 flex flex-col justify-end outline-offset-[-4px]',
              // Below the clock and the header that lie over the large one.
              featured
                ? 'top-[calc(var(--rf-safe-top)+3.5rem)] p-5 pr-16 md:top-0 md:p-7 md:pr-20'
                : 'top-0 p-3 pr-12',
            )}
          >
            <span
              className={cn(
                'line-clamp-2 [overflow-wrap:anywhere]',
                featured
                  ? 'font-display text-[clamp(1.75rem,8vw,2.25rem)] leading-[1.06] font-[650] tracking-[-0.02em]'
                  : 'text-body leading-tight font-semibold',
              )}
            >
              {project.name}
            </span>
            <span
              className={cn(
                'text-white/85 tabular-nums',
                featured ? 'mt-2 text-body' : 'text-small',
              )}
            >
              {length}
              {featured && ` · ${formatAgo(project.updatedAt)}`}
            </span>
          </Link>
        </div>
      )}
      <button
        type="button"
        aria-label={`Options for ${project.name}`}
        title={`Options for ${project.name}`}
        onClick={() => setMenu(true)}
        className={cn(
          'pressable absolute grid size-11 place-items-center',
          list
            ? 'top-1/2 right-0 -translate-y-1/2 text-muted hover:text-fg'
            : featured
              ? 'right-2 bottom-3 text-white md:right-4 md:bottom-5'
              : 'right-0 bottom-0 text-white',
        )}
      >
        <Ellipsis size={20} aria-hidden />
      </button>

      <AdaptiveModal
        open={menu}
        onClose={() => setMenu(false)}
        title={project.name}
        snapPoints={[0.42]}
      >
        <div className="-mx-2 flex flex-col gap-0.5">
          <Button
            variant="ghost"
            className="justify-start"
            icon={<CopyPlus size={18} />}
            onClick={() => {
              setMenu(false)
              setRemake(true)
            }}
            data-testid="project-remake"
          >
            Make another reel from these
          </Button>
          <Button
            variant="ghost"
            className="justify-start"
            icon={<Copy size={18} />}
            loading={duplicate.isPending}
            onClick={() =>
              duplicate.mutate(project.id, {
                onSuccess: () => {
                  setMenu(false)
                  toast.success('Duplicated')
                },
                onError: (e) => toast.error('Could not duplicate', e.message),
              })
            }
          >
            Duplicate
          </Button>
          <Button
            variant="ghost"
            className="justify-start text-danger"
            icon={<Trash2 size={18} />}
            onClick={() => {
              setMenu(false)
              setDropMedia(false)
              remove.reset()
              setConfirm(true)
            }}
          >
            Delete…
          </Button>
        </div>
      </AdaptiveModal>

      {remake && (
        <Suspense>
          <RemakeSheet
            open
            projectId={project.id}
            projectName={project.name}
            onClose={() => setRemake(false)}
          />
        </Suspense>
      )}

      <AdaptiveModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete this reel?"
        description={
          dropMedia
            ? `“${project.name}” will be deleted, with the media no other reel uses.`
            : `“${project.name}” will be deleted. Your media stays in the library.`
        }
        locked={remove.isPending}
        snapPoints={[0.34]}
        footer={
          <>
            <Button block onClick={() => setConfirm(false)} disabled={remove.isPending}>
              Cancel
            </Button>
            <Button
              block
              variant="danger"
              loading={remove.isPending}
              disabled={offline}
              onClick={() =>
                remove.mutate(dropMedia ? { id: project.id, media: 'unused' } : project.id, {
                  onSuccess: () => setConfirm(false),
                })
              }
            >
              Delete
            </Button>
          </>
        }
      >
        {offline ? (
          <p role="status" className="text-small">
            Reconnect to your computer to delete this reel.
          </p>
        ) : remove.error ? (
          <p role="alert" className="text-small text-danger">
            {remove.error instanceof ApiError && remove.error.status === 0
              ? 'The computer did not confirm deletion. Check your reels before trying again.'
              : remove.error.message}
          </p>
        ) : null}
        <label className="flex min-h-11 items-center gap-3 text-small">
          <input
            type="checkbox"
            checked={dropMedia}
            onChange={(e) => setDropMedia(e.target.checked)}
            className="size-5 accent-[var(--rf-accent)]"
            data-testid="delete-media"
          />
          Also delete media only this reel uses
        </label>
      </AdaptiveModal>
    </div>
  )
}
