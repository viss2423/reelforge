import type { Asset } from '@reelforge/core'
import { useNavigate } from 'react-router'
import { useCreateProject, usePrepareEditor } from '@/api/queries.ts'
import { holdUpdate } from '@/app/updates.ts'
import { toast } from '@/components/Toast.tsx'
import { enqueueUploads } from '@/state/uploads.ts'

/** "Reel 15 Dec, 14:32": tells one new reel from the next in the list. */
export const newProjectName = (now = new Date()): string =>
  `Reel ${now.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`

/**
 * Creates a project and opens it. With files, they upload in the background and the editor
 * places each on the timeline (in pick order) as soon as it arrives — the user can start
 * editing the first clip while the rest are still uploading. Library assets ("From your
 * library") are placed straight away, in pick order, without uploading anything.
 */
export const useStartProject = () => {
  const prepare = usePrepareEditor()
  const create = useCreateProject()
  const navigate = useNavigate()
  /** `tool` opens the editor on that AI tool (Home's quick tools). */
  const start = async (files: ReadonlyArray<File | Asset> = [], tool?: string): Promise<void> => {
    // The picked files exist only in this page until they are queued.
    const release = holdUpdate()
    try {
      prepare()
      const project = await create.mutateAsync({ name: newProjectName() })
      if (files.length) enqueueUploads(files, { projectId: project.id, addToTimeline: true })
      void navigate(`/p/${project.id}${tool ? `?tool=${encodeURIComponent(tool)}` : ''}`)
    } catch (err) {
      toast.error('Could not create the project', err instanceof Error ? err.message : undefined)
    } finally {
      release()
    }
  }
  return { start, pending: create.isPending }
}
