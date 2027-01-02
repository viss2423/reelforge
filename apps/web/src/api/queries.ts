/**
 * Server state via TanStack Query. Lists are kept fresh by WebSocket events
 * (`applyServerEvent`) rather than polling, so the UI updates the instant the host
 * finishes a proxy or an export makes progress.
 */
import type { Asset, ExportSettings, Job, ServerEvent } from '@reelforge/core'
import {
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import { ApiError, type CreateProjectInput } from './client.ts'
import { onServedBuild } from '@/app/updates.ts'
import { api } from './index.ts'
import { requestProject } from './projectCopy.ts'
import { yieldBackground } from '@/app/background.ts'
import { undoVote, withVote } from '@/lib/trends.ts'
import { noteReel } from '@/state/reels.ts'
import { outOfReach } from '@/state/connection.ts'
import type { ProjectSummary, Trends, TrendSettings, TrendVote } from './schemas.ts'

export const qk = {
  health: ['health'] as const,
  projects: ['projects'] as const,
  project: (id: string) => ['project', id] as const,
  assets: ['assets'] as const,
  assetUsage: ['assets', 'usage'] as const,
  jobs: ['jobs'] as const,
  packs: ['packs'] as const,
  trends: ['trends'] as const,
  system: ['system'] as const,
  devices: ['devices'] as const,
  remote: ['remote'] as const,
  updates: ['updates'] as const,
  assistLog: ['assistLog'] as const,
}

export const createQueryClient = (): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        // Auth and validation errors won't fix themselves; only retry transient failures.
        retry: (count, err) => count < 2 && (!(err instanceof ApiError) || err.retryable),
        refetchOnWindowFocus: true,
      },
      mutations: { retry: false },
    },
  })

/** Replace-by-id or prepend. Returns the same array when nothing changed. */
export const upsertById = <T extends { id: string }>(
  list: readonly T[] | undefined,
  item: T,
): T[] | undefined => {
  if (!list) return list
  const i = list.findIndex((x) => x.id === item.id)
  if (i === -1) return [item, ...list]
  const next = list.slice()
  next[i] = item
  return next
}

/**
 * What the socket said lately, and when. A list that left the host before that can arrive after
 * it: a save that was cancelled then counted as running for good, since no more news came of it.
 */
const heard = new Map<string, { nr: number; item: Job | Asset }>()
let news = 0

const hear = (item: Job | Asset): void => {
  heard.delete(item.id)
  heard.set(item.id, { nr: ++news, item })
  if (heard.size > 500) heard.delete(heard.keys().next().value!)
}

/** The answer to a request made after `since` news, with what was heard while it was under way. */
const withHeard = <T extends Job | Asset>(list: T[], since: number): T[] =>
  list.map((x) => {
    const h = heard.get(x.id)
    return h && h.nr > since ? (h.item as T) : x
  })

/** A single change must never turn an incomplete or stale snapshot into a fresh library. */
export function patchAssets(qc: QueryClient, patch: (list: Asset[]) => Asset[] | undefined) {
  const stale = qc.getQueryState(qk.assets)?.isInvalidated
  qc.setQueryData<Asset[]>(qk.assets, (list) => list && patch(list))
  if (stale) void qc.invalidateQueries({ queryKey: qk.assets, exact: true, refetchType: 'none' })
}

/** Folds a realtime event into the query cache. */
export const applyServerEvent = (qc: QueryClient, e: ServerEvent): void => {
  switch (e.type) {
    case 'job':
      hear(e.job)
      qc.setQueryData<Job[]>(qk.jobs, (l) => upsertById(l, e.job))
      if (e.job.kind === 'trends' && e.job.status !== 'queued')
        void qc.invalidateQueries({ queryKey: qk.trends })
      return
    case 'asset':
      hear(e.asset)
      patchAssets(qc, (l) => upsertById(l, e.asset))
      return
    case 'project':
      void qc.invalidateQueries({ queryKey: qk.projects })
      return
    case 'reel': {
      const { reel } = e
      noteReel(reel)
      qc.setQueryData<ProjectSummary[]>(qk.projects, (l) =>
        l?.map((p) => (p.id === reel.projectId ? { ...p, reel } : p)),
      )
      return
    }
    case 'packs':
      void qc.invalidateQueries({ queryKey: qk.packs })
      void qc.invalidateQueries({ queryKey: qk.trends })
      return
    case 'hello':
      onServedBuild(e.webBuild)
      return
  }
}

/**
 * The app is looked at again and what it shows may be old: asked for at once, next to the
 * socket. What changes before that is open is caught by `refetchAfterReconnect`, as always.
 */
export const refetchOnWake = (qc: QueryClient): void => {
  for (const key of [qk.jobs, qk.assets, qk.projects]) void qc.invalidateQueries({ queryKey: key })
}

/** After a reconnect we may have missed events: refetch everything event-driven. */
export const refetchAfterReconnect = (qc: QueryClient, silent = false): void => {
  // Reads still waiting on the connection that died go out again on the new one.
  api.renewConnections(silent)
  for (const key of [qk.jobs, qk.assets, qk.projects]) void qc.invalidateQueries({ queryKey: key })
  // And whatever could not be loaded while the host was out of reach.
  void qc.refetchQueries({
    type: 'active',
    predicate: (q) => q.state.status === 'error' && q.state.fetchStatus === 'idle',
  })
}

/* ------------------------------------------------------------------ queries */

export const useHealth = () =>
  useQuery({
    queryKey: qk.health,
    queryFn: ({ signal }) => api.health(signal),
    staleTime: 5 * 60_000,
  })

const projectsOptions = {
  queryKey: qk.projects,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const list = await api.projects(signal)
    for (const p of list) if (p.reel) noteReel(p.reel)
    return list
  },
}

export const useProjects = () => useQuery(projectsOptions)

const assetListOptions = {
  queryKey: qk.assets,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const since = news
    return withHeard(await api.assets(signal), since)
  },
  staleTime: Number.POSITIVE_INFINITY,
}

/** Clip metadata, unless it is here already (the socket keeps it current). */
export const prefetchAssets = (qc: QueryClient): Promise<void> => qc.prefetchQuery(assetListOptions)

/** Start fetching the project and clip metadata alongside the editor chunk, on an actual open. */
export function usePrepareEditor() {
  const qc = useQueryClient()
  return (projectId?: string) => {
    yieldBackground()
    if (projectId) requestProject(projectId)
    void prefetchAssets(qc)
    void import('@/editor/EditorScreen.tsx').catch(() => undefined)
  }
}

/**
 * What the first screen needs, asked for while its code is still loading: on a slow link the
 * two would otherwise wait for each other.
 */
export const prefetchRoute = (qc: QueryClient, pathname: string): void => {
  const project = /^\/p\/([^/]+)$/.exec(pathname)?.[1]
  if (project) {
    requestProject(decodeURIComponent(project))
    void prefetchAssets(qc)
    void qc.prefetchQuery(packsOptions)
  } else if (pathname === '/') void qc.prefetchQuery(projectsOptions)
}

/** Assets are event-driven; never consider them stale on their own. */
export const useAssets = <T = Asset[]>(select?: (a: Asset[]) => T): UseQueryResult<T> =>
  useQuery({
    ...assetListOptions,
    select,
  })

/** Which projects use each asset (library picker, delete dialogs). */
export const useAssetUsage = (enabled = true) =>
  useQuery({
    queryKey: qk.assetUsage,
    queryFn: ({ signal }) => api.assetUsage(signal),
    enabled,
  })

export const jobsOptions = {
  queryKey: qk.jobs,
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const since = news
    return withHeard(await api.jobs({}, signal), since)
  },
  staleTime: Number.POSITIVE_INFINITY,
}

export const useJobs = <T = Job[]>(select?: (j: Job[]) => T): UseQueryResult<T> =>
  useQuery({ ...jobsOptions, select })

export const isActiveJob = (j: Job): boolean => j.status === 'queued' || j.status === 'running'

export const isRunningExport = (j: Job, projectId: string | null): boolean =>
  j.kind === 'export' && j.projectId === projectId && isActiveJob(j)

/** Export jobs, newest first. */
export const selectExports = (jobs: Job[]): Job[] =>
  jobs.filter((j) => j.kind === 'export').sort((a, b) => b.createdAt.localeCompare(a.createdAt))

const packsOptions = {
  queryKey: qk.packs,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.packs(signal),
  staleTime: 10 * 60_000,
}

export const usePacks = () => useQuery(packsOptions)

/** Trending Now (optionally one region / one niche); every variant refreshes together. */
export const useTrends = (opts: { region?: string; niche?: string } = {}) =>
  useQuery({
    queryKey: [...qk.trends, opts.region ?? 'ALL', opts.niche ?? ''],
    queryFn: ({ signal }) => api.trends(signal, opts),
    staleTime: 5 * 60_000,
    placeholderData: (prev) => prev,
    // Source ranking can finish before the first AI job or before a reconnecting socket.
    refetchInterval: ({ state: { data } }) =>
      data?.enabled && (data.running || (!data.rerankedAt && !data.generatedAt)) ? 10_000 : false,
  })

export const useSystem = () =>
  useQuery({ queryKey: qk.system, queryFn: ({ signal }) => api.system(signal), staleTime: 60_000 })

export const useDevices = () =>
  useQuery({ queryKey: qk.devices, queryFn: ({ signal }) => api.devices(signal) })

/** Canonical address + QR (Settings → Remote access). */
export const useRemoteAccess = () =>
  useQuery({ queryKey: qk.remote, queryFn: ({ signal }) => api.remote(signal), staleTime: 60_000 })

/** Self-update state (Settings → Updates). */
export const useUpdates = () =>
  useQuery({
    queryKey: qk.updates,
    queryFn: ({ signal }) => api.updates(signal),
    staleTime: 30_000,
  })

export const useSetUpdates = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) => api.setUpdates(enabled),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.updates }),
  })
}

export const useCheckUpdates = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.checkUpdates(),
    // the updater writes its result a few seconds later
    onSuccess: () => {
      setTimeout(() => void qc.invalidateQueries({ queryKey: qk.updates }), 5_000)
    },
  })
}

/* ------------------------------------------------------------------ mutations */

export const useCreateProject = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateProjectInput) => api.createProject(input),
    onSuccess: (p) => {
      qc.setQueryData(qk.project(p.id), p)
      void qc.invalidateQueries({ queryKey: qk.projects })
    },
  })
}

export const useDeleteProject = () => {
  const qc = useQueryClient()
  return useMutation({
    // Never let a destructive tap sit in the offline queue and run on reconnect.
    networkMode: 'always',
    mutationFn: (v: string | { id: string; media?: 'keep' | 'unused' }) => {
      if (outOfReach()) throw new ApiError(0, 'Reconnect to your computer to delete this reel.')
      return typeof v === 'string'
        ? api.deleteProject(v)
        : api.deleteProject(v.id, { media: v.media })
    },
    onError: (e) => {
      // If the reply was lost, check what survived without sending another DELETE.
      if (e instanceof ApiError && e.status === 0) {
        void qc.invalidateQueries({ queryKey: qk.projects })
        void qc.invalidateQueries({ queryKey: qk.assets })
      }
    },
    onSuccess: (_v, v) => {
      const id = typeof v === 'string' ? v : v.id
      qc.removeQueries({ queryKey: qk.project(id) })
      void qc.invalidateQueries({ queryKey: qk.projects })
      void qc.invalidateQueries({ queryKey: qk.assets })
    },
  })
}

export const useDuplicateProject = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.duplicateProject(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.projects }),
  })
}

/**
 * Starts an export, or returns the one already running for this project: after a reload the
 * job list may still be loading, and a second identical render would only slow the first.
 */
export const useStartExport = () => {
  const qc = useQueryClient()
  return useMutation({
    // (The host answers with the one that is there when it is the same video.)
    mutationFn: (v: { projectId: string; settings: ExportSettings }) =>
      api.startExport(v.projectId, v.settings),
    onSuccess: (job) => {
      qc.setQueryData<Job[]>(qk.jobs, (l) => upsertById(l, job) ?? [job])
    },
  })
}

export const useCancelJob = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.cancelJob(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.jobs }),
  })
}

export const useDeleteAsset = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.deleteAsset(id),
    onSuccess: (_v, id) => patchAssets(qc, (l) => l.filter((a) => a.id !== id)),
  })
}

export const useRevokeDevice = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.revokeDevice(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.devices }),
  })
}

export const useRefreshTrends = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.refreshTrends(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.trends }),
  })
}

export const useTrendIdea = () =>
  useMutation({ mutationFn: (topic: string) => api.trendIdea(topic) })

const trendFeedbackKey = ['trendFeedback'] as const

/**
 * Thumbs up/down on a topic or its idea. Optimistic: every cached Trending view shows the vote
 * (a thumbs-down hides the topic) at once and goes back if the host refuses; the host's
 * re-rank follows. Votes can overlap (quick taps): a refused one takes back only its own topic,
 * and the feed is fetched again once the last of them is answered, so a refetch never wipes a
 * vote still on its way.
 */
export const useTrendFeedback = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: trendFeedbackKey,
    mutationFn: ({ topic, vote }: { topic: string; vote: TrendVote | 'clear' }) =>
      api.trendFeedback(topic, vote),
    onMutate: async ({ topic, vote }) => {
      await qc.cancelQueries({ queryKey: qk.trends })
      const previous = qc.getQueriesData<Trends>({ queryKey: qk.trends })
      qc.setQueriesData<Trends>({ queryKey: qk.trends }, (t) => t && withVote(t, topic, vote))
      return { previous }
    },
    onError: (_err, { topic, vote }, ctx) => {
      for (const [key, before] of ctx?.previous ?? [])
        if (before) qc.setQueryData<Trends>(key, (t) => t && undoVote(t, before, topic, vote))
    },
    onSettled: () => {
      // This vote still counts as pending here.
      if (qc.isMutating({ mutationKey: trendFeedbackKey }) <= 1)
        void qc.invalidateQueries({ queryKey: qk.trends })
    },
  })
}

export const useTrendSettings = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (s: Partial<TrendSettings>) => api.setTrendSettings(s),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.trends }),
  })
}

/** Requests the chat / Ask bar could not do (Settings → Advanced → AI assistant). */
export const useAssistLog = () =>
  useQuery({
    queryKey: qk.assistLog,
    queryFn: ({ signal }) => api.assistLog(signal),
    staleTime: 0,
  })

export const useClearAssistLog = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.clearAssistLog(),
    onSuccess: () => qc.setQueryData(qk.assistLog, { entries: [] }),
  })
}

export const useSyncPacks = () => {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.syncPacks(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.packs }),
  })
}
