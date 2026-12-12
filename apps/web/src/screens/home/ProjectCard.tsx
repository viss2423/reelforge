import { Clapperboard, Copy, CopyPlus, Ellipsis, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api/index.ts'
import { useDeleteProject, useDuplicateProject } from '@/api/queries.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { toast } from '@/components/Toast.tsx'
import { RemakeSheet } from '@/editor/chat/RemakeSheet.tsx'
import { formatAgo, formatDuration, formatRelative } from '@/lib/format.ts'

/** 9:16 project tile with poster, duration and an actions menu. */
export function ProjectCard({ project }: { project: ProjectSummary }) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  const [remake, setRemake] = useState(false)
  const [dropMedia, setDropMedia] = useState(false)
  const remove = useDeleteProject()
  const duplicate = useDuplicateProject()

  return (
    <div className="group relative" data-testid="project-card">
      <Link to={`/p/${project.id}`} className="pressable block rounded-xl">
        <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-surface-2 shadow-card">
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
              className="absolute inset-0 size-full object-cover"
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center text-subtle">
              <Clapperboard size={24} strokeWidth={1.75} aria-hidden />
            </div>
          )}
          {project.duration > 0 && (
            <span className="scrim absolute bottom-1.5 left-1.5 rounded-md px-1.5 py-0.5 text-label font-medium tabular-nums">
              {formatDuration(project.duration)}
            </span>
          )}
        </div>
        <div className="pt-2">
          <p className="truncate text-small font-medium">{project.name}</p>
          <p
            className="truncate text-xs text-muted tabular-nums"
            title={formatRelative(project.updatedAt)}
          >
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
        className="pressable absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-black/40 text-white before:absolute before:-inset-1.5 before:content-[''] focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100"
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
              setConfirm(true)
            }}
          >
            Delete…
          </Button>
        </div>
      </AdaptiveModal>

      {remake && (
        <RemakeSheet
          open
          projectId={project.id}
          projectName={project.name}
          onClose={() => setRemake(false)}
        />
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
