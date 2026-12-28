/** The export that shows the open reel as it is now: running, waiting or finished. */
import type { Job } from '@reelforge/core'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/index.ts'
import { isRunningExport, useJobs } from '@/api/queries.ts'
import { useEditor, useProjectId } from '@/state/selectors.ts'

/** `known`: the host said so; until it has answered, one that is running is most likely the one. */
export const useReelVideo = (): { job?: Job | undefined; known: boolean } => {
  const projectId = useProjectId()
  const revision = useEditor((s) => s.sync.revision)
  // A change the host does not have yet: whatever it made is an earlier version.
  const changed = useEditor((s) => s.sync.status === 'pending' || s.sync.status === 'saving')
  const mine = useJobs((l) =>
    l.filter((j) => j.kind === 'export' && j.projectId === projectId),
  ).data
  const states = mine?.map((j) => `${j.id}:${j.status}`).join()
  const asked = useQuery({
    queryKey: ['reelVideo', projectId, revision, states],
    queryFn: ({ signal }) => api.reelVideo(projectId!, signal),
    enabled: !!projectId && !changed,
    staleTime: Number.POSITIVE_INFINITY,
    // It finished: the same video, asked for again.
    placeholderData: (was, query) =>
      query?.queryKey[1] === projectId && query?.queryKey[2] === revision ? was : undefined,
  })
  if (changed) return { known: false }
  if (asked.data === undefined)
    return { job: mine?.find((j) => isRunningExport(j, projectId)), known: false }
  const { job } = asked.data
  // The list hears of its progress.
  return { job: job ? (mine?.find((j) => j.id === job.id) ?? job) : undefined, known: true }
}
