import { ClipFrames } from '@/components/ClipFrames.tsx'
import { ArrowUpRight, Clapperboard, Copy, CopyPlus, Ellipsis, Trash2 } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api/index.ts'
import { usePrepareEditor, useDeleteProject, useDuplicateProject } from '@/api/queries.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatAgo, formatDuration, formatRelative } from '@/lib/format.ts'

const RemakeSheet = lazy(async () => ({
  default: (await import('@/editor/chat/RemakeSheet.tsx')).RemakeSheet,
}))

/** A project poster in the recent grid or compact library list. */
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
  const [posterFailed, setPosterFailed] = useState(false)
  const [remake, setRemake] = useState(false)
  const [dropMedia, setDropMedia] = useState(false)
  const prepare = usePrepareEditor()
  const remove = useDeleteProject()
  const duplicate = useDuplicateProject()

  return (
    <div
      className={cn(
        'group relative',
        list && 'rounded-md hover:bg-surface-2 focus-within:bg-surface-2',
      )}
      data-testid="project-card"
    >
      <Link
        onClick={(e) => {
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) prepare(project.id)
        }}
        to={`/p/${project.id}`}
        className={cn(
          'pressable rounded-md',
          list ? 'flex items-center gap-3 py-2 pr-12 sm:gap-4 sm:pl-2 sm:pr-16' : 'block',
        )}
      >
        <div
          className={cn(
            'relative overflow-hidden',
            list
              ? 'h-15 w-12 shrink-0 rounded-md bg-surface-2'
              : featured
                ? 'h-[clamp(10rem,64vw,18rem)] md:h-60 short-wide:h-44 rounded-2xl bg-neutral-800 lg:h-64'
                : 'aspect-[4/5] rounded-xl bg-surface-2',
          )}
        >
          {(project.coverAt !== undefined || project.thumbAssetId) && !posterFailed ? (
            <img
              src={
                project.coverAt !== undefined
                  ? api.coverUrl(project.id, { thumb: true, v: project.coverAt })
                  : api.posterUrl(project.thumbAssetId!)
              }
              alt=""
              loading={featured ? 'eager' : 'lazy'}
              fetchPriority={featured ? 'high' : 'auto'}
              decoding="async"
              onError={() => setPosterFailed(true)}
              className={cn(
                'absolute inset-0 size-full object-cover',
                !list &&
                  'motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.035]',
              )}
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center text-subtle">
              {featured ? (
                <ClipFrames className="absolute right-[12%] w-28 -rotate-6 opacity-90 sm:w-40" />
              ) : (
                <Clapperboard size={24} strokeWidth={1.75} aria-hidden />
              )}
            </div>
          )}
          {featured && (
            <div className="absolute inset-0 flex flex-col justify-between bg-linear-to-t from-black/85 via-black/15 to-black/25 p-4 text-white sm:p-6">
              <span className="inline-flex w-fit items-center gap-2 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium">
                <span className="size-1.5 rounded-full bg-[#ff764d]" aria-hidden />
                Continue editing
              </span>
              <div className="flex items-end justify-between gap-3">
                <div className="min-w-0">
                  <p
                    className="line-clamp-2 font-display [overflow-wrap:anywhere] text-[clamp(1.4rem,5vw,2rem)] leading-tight font-bold tracking-tight"
                    title={project.name}
                  >
                    {project.name}
                  </p>
                  <p className="mt-1 text-xs text-white/90 tabular-nums">
                    {formatDuration(project.duration)} · {formatAgo(project.updatedAt)}
                  </p>
                </div>
                <span
                  className="grid size-11 shrink-0 place-items-center rounded-full bg-white text-black motion-safe:transition-transform motion-safe:group-hover:-translate-y-1"
                  aria-hidden
                >
                  <ArrowUpRight size={22} />
                </span>
              </div>
            </div>
          )}
          {!featured && !list && project.duration > 0 && (
            <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent px-2.5 pt-6 pb-2 text-xs font-medium text-white tabular-nums">
              {formatDuration(project.duration)}
            </span>
          )}
        </div>
        {!featured && (
          <div
            className={
              list
                ? 'min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,1fr)_5rem_8rem] sm:items-center sm:gap-4'
                : 'pt-2'
            }
          >
            <p
              className={cn(
                'text-sm font-semibold tracking-tight',
                list ? 'truncate' : 'line-clamp-2 [overflow-wrap:anywhere]',
              )}
              title={project.name}
            >
              {project.name}
            </p>
            {list && (
              <span className="hidden text-right text-small text-muted tabular-nums sm:block">
                {project.duration > 0 ? formatDuration(project.duration) : 'Empty'}
              </span>
            )}
            <p
              className={cn(
                'truncate text-xs text-muted tabular-nums',
                list && 'sm:text-right sm:text-small',
              )}
              title={formatRelative(project.updatedAt)}
            >
              {list && (
                <span className="sm:hidden">
                  {project.duration > 0 ? formatDuration(project.duration) : 'Empty'} ·{' '}
                </span>
              )}
              {formatAgo(project.updatedAt)}
            </p>
          </div>
        )}
      </Link>
      {/* Over the poster's corner so the name below gets the full width. */}
      <button
        type="button"
        aria-label={`Options for ${project.name}`}
        title={`Options for ${project.name}`}
        onClick={() => setMenu(true)}
        className={cn(
          'pressable absolute grid size-11 place-items-center rounded-md',
          list
            ? 'top-1/2 right-0 -translate-y-1/2 text-muted hover:bg-surface-2'
            : 'top-0 right-0 text-white before:absolute before:inset-2 before:rounded-full before:bg-black/55 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 motion-safe:transition-opacity [&>svg]:relative',
          featured && 'top-2 right-2',
        )}
      >
        <Ellipsis size={18} aria-hidden />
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
                  toast.success('Project duplicated')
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
        title="Delete project?"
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
              onClick={() =>
                remove.mutate(dropMedia ? { id: project.id, media: 'unused' } : project.id, {
                  onSuccess: () => setConfirm(false),
                  onError: (e) => toast.error('Could not delete', e.message),
                })
              }
            >
              Delete
            </Button>
          </>
        }
      >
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
