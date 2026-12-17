import { Clapperboard, Copy, CopyPlus, Ellipsis, Trash2 } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api/index.ts'
import { useDeleteProject, useDuplicateProject } from '@/api/queries.ts'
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
}: {
  project: ProjectSummary
  list?: boolean
}) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  const [remake, setRemake] = useState(false)
  const [dropMedia, setDropMedia] = useState(false)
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
        to={`/p/${project.id}`}
        className={cn(
          'pressable rounded-md',
          list ? 'flex items-center gap-3 py-2 pr-12 sm:gap-4 sm:pl-2 sm:pr-16' : 'block',
        )}
      >
        <div
          className={cn(
            'relative overflow-hidden rounded-md bg-surface-2',
            list ? 'h-15 w-12 shrink-0' : 'aspect-[4/5] rounded-lg',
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
              loading="lazy"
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
              <Clapperboard size={24} strokeWidth={1.75} aria-hidden />
            </div>
          )}
          {!list && project.duration > 0 && (
            <span className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/70 to-transparent px-2.5 pt-6 pb-2 text-xs font-medium text-white tabular-nums">
              {formatDuration(project.duration)}
            </span>
          )}
        </div>
        <div
          className={
            list
              ? 'min-w-0 flex-1 sm:grid sm:grid-cols-[minmax(0,1fr)_5rem_8rem] sm:items-center sm:gap-4'
              : 'pt-2'
          }
        >
          <p className="truncate text-sm font-semibold tracking-tight" title={project.name}>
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
