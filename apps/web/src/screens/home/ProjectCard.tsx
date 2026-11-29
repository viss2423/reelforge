import { Clapperboard, Copy, EllipsisVertical, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api/index.ts'
import { useDeleteProject, useDuplicateProject } from '@/api/queries.ts'
import type { ProjectSummary } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { toast } from '@/components/Toast.tsx'
import { formatDuration, formatRelative } from '@/lib/format.ts'

/** 9:16 project tile with poster, duration and an actions menu. */
export function ProjectCard({ project }: { project: ProjectSummary }) {
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)
  const remove = useDeleteProject()
  const duplicate = useDuplicateProject()

  return (
    <div className="group relative" data-testid="project-card">
      <Link to={`/p/${project.id}`} className="block rounded-md">
        <div className="relative aspect-[9/16] overflow-hidden rounded-md bg-surface-2 transition-opacity duration-100 group-active:opacity-80">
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
        </div>
        <div className="pt-1.5 pr-7">
          <p className="truncate text-small font-medium">{project.name}</p>
          <p className="truncate text-xs text-muted tabular-nums">
            {project.duration > 0 && `${formatDuration(project.duration)} · `}
            {formatRelative(project.updatedAt)}
          </p>
        </div>
      </Link>
      <IconButton
        label={`Options for ${project.name}`}
        icon={<EllipsisVertical size={18} />}
        className="absolute -right-3 -bottom-1.5 text-muted"
        onClick={() => setMenu(true)}
      />

      <AdaptiveModal
        open={menu}
        onClose={() => setMenu(false)}
        title={project.name}
        snapPoints={[0.34]}
      >
        <div className="flex flex-col gap-2">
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

      <AdaptiveModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete project?"
        description={`“${project.name}” will be deleted. Your media stays in the library.`}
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
                remove.mutate(project.id, {
                  onSuccess: () => setConfirm(false),
                  onError: (e) => toast.error('Could not delete', e.message),
                })
              }
            >
              Delete
            </Button>
          </>
        }
      />
    </div>
  )
}
