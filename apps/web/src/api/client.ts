/**
 * Typed HTTP client for the ReelForge server (see docs/ARCHITECTURE.md → HTTP API).
 *
 * - Auth: same-origin cookie (`credentials: 'include'`) plus `Authorization: Bearer` when a
 *   token is stored, so both browser-managed and header-based auth work.
 * - Validation: responses are parsed with zod in development only (`import.meta.env.DEV &&
 *   Schema` lets the production build drop the schemas entirely).
 * - Errors: non-2xx → `ApiError` with status and parsed body; a 401 also notifies
 *   `onUnauthorized` so the app can return to pairing.
 */
import {
  Asset,
  ExportSettings,
  Job,
  JobKind,
  LibraryTrack,
  MusicImportResult,
  MusicSourceInfo,
  MusicSuggestResult,
  Project,
  ReelStatus,
  type ChatMessage,
  type ChatMessageInput,
  type MusicSearchQuery,
  type MusicSuggestRequest,
} from '@reelforge/core'
import { backoffDelay, sleep } from '@/lib/backoff.ts'
import { z, type ZodType } from 'zod'
import { auth } from './auth.ts'
import type { Diagnostics, RemoteAccess, RemotePair, UpdatesInfo } from './host.ts'
import {
  AssistLogEntry,
  type AssistLogInput,
  ConflictBody,
  Device,
  Health,
  PacksWire,
  PairResult,
  ProjectSummary,
  SaveResult,
  ReelIdea,
  SoundBeats,
  SoundPreviewInfo,
  SystemWire,
  Trends,
  TrendFeedback,
  type TrendSettings,
  type TrendVote,
  type SystemInfo,
  UploadDuplicate,
  UploadInit,
  type AssetUsage,
  UploadStatus,
  type Packs,
} from './schemas.ts'
import { toSystemInfo } from './system.ts'

/** Manifests may arrive as an array or keyed by pack id; the app always sees an array. */
const normalizePacks = (wire: PacksWire): Packs => ({
  index: wire.index,
  manifests: Array.isArray(wire.manifests) ? wire.manifests : Object.values(wire.manifests),
})

export interface MakeClip {
  /** In the library already; otherwise the file is sent for this place. */
  assetId?: string
  soundtrack?: { length: number; start: 'start' | 'drop' }
}

/** The edit the host made, to go on with it here. */
export interface ReelOutcome {
  revision: number
  options: { song?: unknown }
  before: Project
  /** An `AutoEditResult` without its assets; absent when the clips were only laid out. */
  result?: unknown
}

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
  /** Worth retrying: network-ish / overload statuses. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500
  }
}

/** Thrown by `saveProject` on 409: carries the server's current project for rebasing. */
export class RevisionConflict extends Error {
  readonly project: Project
  constructor(project: Project) {
    super(`revision conflict (server at ${project.revision})`)
    this.name = 'RevisionConflict'
    this.project = project
  }
}

type Schema<T> = ZodType<T> | false | undefined

export interface RequestOptions<T> {
  body?: unknown
  /** Raw body (e.g. Blob) sent as-is instead of JSON. */
  rawBody?: BodyInit
  schema?: Schema<T>
  signal?: AbortSignal
  /** Give up waiting after this long (a retryable network error). */
  timeoutMs?: number
  headers?: Record<string, string>
  /**
   * The request may be given up when the connection it was sent on turns out to be dead
   * (`renewConnections`). Reads are, and are sent again; a save opts in and is retried by its
   * caller.
   */
  abandon?: boolean
}

export interface ApiClientOptions {
  /** Origin prefix, '' for same-origin (default). */
  baseUrl?: string
  fetch?: typeof fetch
  getToken?: () => string | null
  onUnauthorized?: () => void
}

/** Tells the host which web build this device runs (Settings → Devices on the host). */
export const BUILD_HEADER = 'x-reelforge-build'

const EXPORT_RETRIES = 5
/** A read with no answer at all for this long is given up (then retried by the query client). */
const READ_ANSWER_MS = 20_000
/** Requests younger than this when a connection comes back are probably on the new one. */
const RENEW_AFTER_MS = 1_500

/** After that, requests keep off the dead connection for as long as TCP may take to notice. */
const AVOID_MS = 120_000

/** Why a request was given up: its connection is dead, a new one works. */
class DeadConnection extends Error {}

/** A timed transfer of the Connection check. */
export interface Transfer {
  bytes: number
  ms: number
}

export interface JobFilter {
  active?: boolean
  projectId?: string
  assetId?: string
}

export interface CreateProjectInput {
  name: string
  templateRef?: string
  assetIds?: string[]
}

const enc = encodeURIComponent

/**
 * Which making of posters and timeline pictures is meant: a device keeps them for a year. 2: in
 * the true shape of photos that a phone stores on their side.
 */
export const PICTURES = 2

/** A trending sound as the host looks it up (title + artist). */
export interface SoundRef {
  title: string
  artist?: string | undefined
}
const soundQuery = (s: SoundRef): string =>
  new URLSearchParams({ title: s.title, ...(s.artist ? { artist: s.artist } : {}) }).toString()

export class ApiClient {
  readonly baseUrl: string
  private readonly fetchImpl: () => typeof fetch
  private readonly getToken: () => string | null
  onUnauthorized: (() => void) | undefined
  /** Every request's transport outcome: false = no answer at all (status 0), true = any reply. */
  onNetwork: ((ok: boolean) => void) | undefined
  /** While the host installs an update, requests wait for it here instead of failing. */
  whileUpdating: (() => Promise<void>) | undefined
  #avoidUntil = 0
  readonly #open = new Set<{ at: number; ctl: AbortController }>()

  constructor(opts: ApiClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? ''
    // Resolve lazily so tests (and polyfills) can replace globalThis.fetch after construction.
    this.fetchImpl = () => opts.fetch ?? globalThis.fetch
    this.getToken = opts.getToken ?? (() => auth.token)
    this.onUnauthorized = opts.onUnauthorized
  }

  /** Headers for requests made outside `request` (uploads via XHR). */
  authHeaders(): Record<string, string> {
    const token = this.getToken()
    return token ? { authorization: `Bearer ${token}` } : {}
  }

  url(path: string): string {
    return `${this.baseUrl}${path}`
  }

  /**
   * The host answered on a new connection (the event socket reconnected). Requests still
   * waiting from before went out on the old one, where a phone that changed network would wait
   * for minutes: reads are sent again, saves fail so that their caller retries. `silent`: the
   * old connection is known to be dead, whether or not anything waits on it.
   */
  renewConnections(silent: boolean, now: number = Date.now()): void {
    const hanging = [...this.#open].filter((r) => now - r.at > RENEW_AFTER_MS)
    if (silent || hanging.length) this.#avoidUntil = now + AVOID_MS
    for (const r of hanging) r.ctl.abort(new DeadConnection())
  }

  /**
   * A page can't close the browser's shared HTTP/2 connection, and a request sent again would
   * wait on the dead one like the first. Browsers keep requests without cookies on a connection
   * of their own; the token in the header authorizes them all the same.
   */
  #credentials(headers: Record<string, string>): RequestCredentials {
    return 'authorization' in headers && Date.now() < this.#avoidUntil ? 'omit' : 'include'
  }

  async request<T>(method: string, path: string, opts: RequestOptions<T> = {}): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      [BUILD_HEADER]: __APP_BUILD__,
      ...this.authHeaders(),
    }
    let body: BodyInit | undefined = opts.rawBody
    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(opts.body)
    }
    Object.assign(headers, opts.headers)
    // A phone that changes network keeps requests waiting on the dead connection for a minute
    // or more unless they are given up here.
    const read = method === 'GET'
    const send = async (again: boolean): Promise<{ res: Response; text: string }> => {
      const ctl = new AbortController()
      const entry = { at: Date.now(), ctl }
      if (read || opts.abandon) this.#open.add(entry)
      const signals = [ctl.signal]
      if (opts.signal) signals.push(opts.signal)
      if (opts.timeoutMs !== undefined) signals.push(AbortSignal.timeout(opts.timeoutMs))
      // Only until the answer starts: a long list may take its time on a slow link.
      const silent =
        read && opts.timeoutMs === undefined
          ? setTimeout(
              () => ctl.abort(new DOMException('no answer from the computer', 'TimeoutError')),
              READ_ANSWER_MS,
            )
          : undefined
      try {
        const res = await this.fetchImpl()(this.url(path), {
          method,
          headers,
          body: body ?? null,
          credentials: this.#credentials(headers),
          signal: signals.length > 1 ? AbortSignal.any(signals) : ctl.signal,
        })
        clearTimeout(silent)
        return { res, text: res.status === 204 ? '' : await res.text() }
      } catch (err) {
        if (!(ctl.signal.reason instanceof DeadConnection) || opts.signal?.aborted) throw err
        if (read && !again) return send(true)
        throw ctl.signal.reason
      } finally {
        clearTimeout(silent)
        this.#open.delete(entry)
      }
    }
    let res: Response
    let text: string
    try {
      if (this.whileUpdating) await this.whileUpdating()
      opts.signal?.throwIfAborted()
      ;({ res, text } = await send(false))
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err
      this.onNetwork?.(false)
      throw new ApiError(0, err instanceof Error ? err.message : 'Network error')
    }
    this.onNetwork?.(true)
    let data: unknown = undefined
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    if (!res.ok) {
      if (res.status === 401) this.onUnauthorized?.()
      // The host replies `{ error: { code, message } }`.
      const wire = data as { error?: { message?: unknown }; message?: unknown } | undefined
      const said = wire?.error?.message ?? wire?.message
      const msg =
        (typeof said === 'string' ? said : undefined) ?? `${method} ${path} failed (${res.status})`
      throw new ApiError(res.status, msg, data)
    }
    if (opts.schema) {
      const parsed = opts.schema.safeParse(data)
      if (!parsed.success) {
        console.error(`[api] ${method} ${path}: response does not match schema`, parsed.error)
        throw new ApiError(res.status, `Unexpected response from ${path}`, data)
      }
      return parsed.data
    }
    return data as T
  }

  /* ---------------------------------------------------------------- system & auth */

  health(signal?: AbortSignal): Promise<Health> {
    return this.request('GET', '/api/health', { schema: import.meta.env.DEV && Health, signal })
  }
  pair(code: string, deviceName: string): Promise<PairResult> {
    return this.request('POST', '/api/pair', {
      body: { code, deviceName },
      schema: import.meta.env.DEV && PairResult,
    })
  }
  pairLocal(): Promise<PairResult> {
    return this.request('POST', '/api/pair/local', { schema: import.meta.env.DEV && PairResult })
  }
  devices(signal?: AbortSignal): Promise<Device[]> {
    return this.request('GET', '/api/devices', {
      schema: import.meta.env.DEV && z.array(Device),
      signal,
    })
  }
  revokeDevice(id: string): Promise<void> {
    return this.request('DELETE', `/api/devices/${enc(id)}`)
  }
  /**
   * Loads the host's local AI model ahead of use, and the speech model when there is footage
   * to listen to (best effort: failures are ignored). `chat`: about to send a message.
   */
  async warmAi(speech = false, chat = false): Promise<void> {
    try {
      await this.request('POST', '/api/ai/warm', { body: { speech, chat } })
    } catch {
      // Optional: the first AI request loads the model anyway.
    }
  }
  async system(signal?: AbortSignal): Promise<SystemInfo> {
    const wire = await this.request<SystemWire>('GET', '/api/system', {
      schema: import.meta.env.DEV && SystemWire,
      signal,
    })
    return toSystemInfo(wire)
  }

  /* ---------------------------------------------------------------- projects */

  projects(signal?: AbortSignal): Promise<ProjectSummary[]> {
    return this.request('GET', '/api/projects', {
      schema: import.meta.env.DEV && z.array(ProjectSummary),
      signal,
    })
  }
  project(id: string, signal?: AbortSignal): Promise<Project> {
    return this.request('GET', `/api/projects/${enc(id)}`, {
      schema: import.meta.env.DEV && Project,
      signal,
    })
  }
  createProject(input: CreateProjectInput): Promise<Project> {
    return this.request('POST', '/api/projects', {
      body: input,
      schema: import.meta.env.DEV && Project,
    })
  }
  /**
   * Optimistic-concurrency save. Resolves with the new revision; throws `RevisionConflict`
   * (with the server's project) when someone else saved first.
   */
  async saveProject(
    project: Project,
    expectedRevision: number,
    deviceId: string,
    signal?: AbortSignal,
  ): Promise<number> {
    try {
      const res = await this.request<SaveResult>('PUT', `/api/projects/${enc(project.id)}`, {
        body: { project, expectedRevision, deviceId },
        schema: import.meta.env.DEV && SaveResult,
        signal,
        // The sync engine keeps the edits and tells a save that did arrive from a conflict.
        timeoutMs: 30_000,
        abandon: true,
      })
      return res.revision
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const body = import.meta.env.DEV ? ConflictBody.safeParse(err.body) : undefined
        if (body && !body.success) throw err
        const server = (err.body as { project?: Project } | undefined)?.project
        if (server) throw new RevisionConflict(server)
      }
      throw err
    }
  }
  /** `media: 'unused'` also deletes media no other project uses. */
  deleteProject(id: string, o: { media?: 'keep' | 'unused' } = {}): Promise<void> {
    return this.request(
      'DELETE',
      `/api/projects/${enc(id)}${o.media === 'unused' ? '?media=unused' : ''}`,
    )
  }
  /** "Make another reel from these": a new project with the same photos and videos. */
  remakeProject(id: string, o: { name?: string; templateRef?: string } = {}): Promise<Project> {
    return this.request('POST', `/api/projects/${enc(id)}/remake`, {
      body: o,
      schema: import.meta.env.DEV && Project,
    })
  }

  /* ---------------------------------------------------------------- reels the host makes */

  /** Has the host make the reel, from `clips` in this order or from what is in it. */
  makeReel(
    projectId: string,
    options: object,
    clips: readonly MakeClip[],
    signal?: AbortSignal,
  ): Promise<ReelStatus> {
    return this.request('POST', `/api/projects/${enc(projectId)}/make`, {
      body: { options, clips },
      schema: import.meta.env.DEV && ReelStatus,
      signal,
      timeoutMs: 30_000,
    })
  }
  /** Nothing when the host has never made it. */
  reel(projectId: string, signal?: AbortSignal): Promise<ReelStatus | undefined> {
    return this.request('GET', `/api/projects/${enc(projectId)}/make`, { signal })
  }
  reelOutcome(projectId: string, signal?: AbortSignal): Promise<ReelOutcome> {
    return this.request('GET', `/api/projects/${enc(projectId)}/make/outcome`, { signal })
  }
  /** Places for `count` more clips. */
  async addReelClips(projectId: string, count: number): Promise<number[]> {
    const { slots } = await this.request<{ slots: number[] }>(
      'POST',
      `/api/projects/${enc(projectId)}/make/clips`,
      { body: { count } },
    )
    return slots
  }
  reelAction(projectId: string, action: 'cancel' | 'go' | 'again'): Promise<void> {
    return this.request('POST', `/api/projects/${enc(projectId)}/make/${action}`)
  }

  /* ------------------------------------------------------------ notifications */

  /** The host's public key, and whether it knows where to reach this device. */
  push(): Promise<{ key: string; on: boolean }> {
    return this.request('GET', '/api/push')
  }

  pushOn(
    body: Pick<PushSubscriptionJSON, 'endpoint' | 'keys'> & { origin: string },
  ): Promise<void> {
    return this.request('POST', '/api/push', { body })
  }

  pushOff(): Promise<void> {
    return this.request('DELETE', '/api/push')
  }

  pushTest(): Promise<{ sent: boolean }> {
    return this.request('POST', '/api/push/test')
  }

  /* ---------------------------------------------------------------- reel chat */

  chat(projectId: string, signal?: AbortSignal): Promise<{ messages: ChatMessage[] }> {
    return this.request('GET', `/api/projects/${enc(projectId)}/chat`, { signal })
  }
  appendChat(
    projectId: string,
    messages: ChatMessageInput[],
  ): Promise<{ messages: ChatMessage[] }> {
    return this.request('POST', `/api/projects/${enc(projectId)}/chat`, {
      body: { messages },
      signal: AbortSignal.timeout(30_000),
    })
  }
  patchChat(
    projectId: string,
    messageId: string,
    patch: { undone?: boolean; text?: string; changes?: string[] },
  ): Promise<ChatMessage> {
    return this.request('PATCH', `/api/projects/${enc(projectId)}/chat/${enc(messageId)}`, {
      body: patch,
    })
  }
  clearChat(projectId: string): Promise<void> {
    return this.request('DELETE', `/api/projects/${enc(projectId)}/chat`)
  }

  /* ---------------------------------------------------------------- learning log */

  /** Records a request the chat or Ask bar could not do (host learning log). */
  logAssist(entry: AssistLogInput): Promise<AssistLogEntry> {
    return this.request('POST', '/api/assist/log', { body: entry })
  }
  /** Logged requests, newest first. */
  assistLog(signal?: AbortSignal): Promise<{ entries: AssistLogEntry[] }> {
    return this.request('GET', '/api/assist/log', {
      schema: import.meta.env.DEV && z.object({ entries: z.array(AssistLogEntry) }),
      signal,
    })
  }
  clearAssistLog(): Promise<void> {
    return this.request('DELETE', '/api/assist/log')
  }
  duplicateProject(id: string): Promise<Project> {
    return this.request('POST', `/api/projects/${enc(id)}/duplicate`, {
      schema: import.meta.env.DEV && Project,
    })
  }

  /* ---------------------------------------------------------------- uploads & assets */

  /**
   * Starts an upload. With a content `fingerprint` the host may answer that the file is
   * already in the library (`{ duplicate: true, asset }`): nothing needs to be sent.
   */
  initUpload(file: {
    name: string
    size: number
    mime: string
    fingerprint?: string
    /** Of the picture of a photo alone. */
    picture?: string
    /** Preferred chunk size (the host clamps it). */
    chunkSize?: number
    /** The place in a reel the host makes. */
    reel?: { projectId: string; slot: number }
  }): Promise<UploadInit | UploadDuplicate> {
    return this.request('POST', '/api/uploads', {
      body: file,
      schema: import.meta.env.DEV && z.union([UploadDuplicate, UploadInit]),
    })
  }
  /** An upload begun earlier now is for this reel. */
  wantUpload(
    uploadId: string,
    reel: { projectId: string; slot: number },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.request('PUT', `/api/uploads/${enc(uploadId)}/reel`, {
      body: reel,
      signal,
      timeoutMs: 30_000,
    })
  }
  uploadStatus(uploadId: string, signal?: AbortSignal): Promise<UploadStatus> {
    return this.request('GET', `/api/uploads/${enc(uploadId)}`, {
      schema: import.meta.env.DEV && UploadStatus,
      signal,
      timeoutMs: 30_000,
    })
  }
  chunkUrl(uploadId: string, index: number): string {
    return this.url(`/api/uploads/${enc(uploadId)}/chunks/${index}`)
  }
  completeUpload(uploadId: string, signal?: AbortSignal): Promise<Asset> {
    return this.request('POST', `/api/uploads/${enc(uploadId)}/complete`, {
      schema: import.meta.env.DEV && Asset,
      signal,
      // The host reads the whole file once: seconds for a long 4K clip.
      timeoutMs: 120_000,
    })
  }
  assets(signal?: AbortSignal): Promise<Asset[]> {
    return this.request('GET', '/api/assets', {
      schema: import.meta.env.DEV && z.array(Asset),
      signal,
    })
  }
  asset(id: string, signal?: AbortSignal): Promise<Asset> {
    return this.request('GET', `/api/assets/${enc(id)}`, {
      schema: import.meta.env.DEV && Asset,
      signal,
    })
  }
  deleteAsset(id: string, o: { force?: boolean } = {}): Promise<void> {
    return this.request('DELETE', `/api/assets/${enc(id)}${o.force ? '?force=1' : ''}`)
  }
  /** The paper pieces of these photos and the sheets they go on, made where missing. */
  papers(assetIds: readonly string[], signal?: AbortSignal): Promise<Asset[]> {
    return this.request('POST', '/api/papers', { body: { assetIds }, signal })
  }
  /** The ideas behind the last reels, newest first. */
  reelIdeas(signal?: AbortSignal): Promise<{ id: string; idea: string }[]> {
    return this.request('GET', '/api/reels/ideas', { signal })
  }
  /** Which projects use each asset (unused assets are absent). */
  assetUsage(signal?: AbortSignal): Promise<AssetUsage> {
    return this.request('GET', '/api/assets/usage', { signal })
  }

  /* ---------------------------------------------------------------- jobs & exports */

  createJob(input: {
    kind: JobKind
    payload: unknown
    projectId?: string
    assetId?: string
    /** Repeating a request with the same id returns the job it already started. */
    requestId?: string
  }): Promise<Job> {
    if (import.meta.env.DEV) JobKind.parse(input.kind)
    return this.request('POST', '/api/jobs', {
      body: input,
      schema: import.meta.env.DEV && Job,
      ...(input.requestId ? { timeoutMs: 15_000 } : {}),
    })
  }
  /** Starts an export job for a project. */
  exportProject(projectId: string, settings: ExportSettings, requestId?: string): Promise<Job> {
    if (import.meta.env.DEV) ExportSettings.parse(settings)
    return this.createJob({
      kind: 'export',
      payload: { projectId, settings },
      projectId,
      ...(requestId ? { requestId } : {}),
    })
  }
  /**
   * `exportProject` over an unreliable connection: when the reply is lost (the phone was locked
   * or changed network) it asks again, and the host answers with the export it already started.
   */
  async startExport(
    projectId: string,
    settings: ExportSettings,
    retryBaseMs?: number,
  ): Promise<Job> {
    const requestId = crypto.randomUUID()
    return this.patiently(() => this.exportProject(projectId, settings, requestId), retryBaseMs)
  }

  /** Asks again when nobody answers: a new version of the app takes over in less than a second. */
  async patiently<T>(ask: () => Promise<T>, retryBaseMs?: number): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await ask()
      } catch (err) {
        if (!(err instanceof ApiError) || !err.retryable || attempt >= EXPORT_RETRIES) throw err
        await sleep(backoffDelay(attempt, { base: retryBaseMs ?? 500, max: 8_000 }))
      }
    }
  }
  jobs(filter: JobFilter = {}, signal?: AbortSignal): Promise<Job[]> {
    const q = new URLSearchParams()
    if (filter.active) q.set('active', '1')
    if (filter.projectId) q.set('projectId', filter.projectId)
    if (filter.assetId) q.set('assetId', filter.assetId)
    const qs = q.size ? `?${q.toString()}` : ''
    return this.request('GET', `/api/jobs${qs}`, {
      schema: import.meta.env.DEV && z.array(Job),
      signal,
    })
  }
  /** The export that shows this reel as it is now, if there is one. */
  reelVideo(projectId: string, signal?: AbortSignal): Promise<{ job: Job | null }> {
    return this.request('GET', `/api/projects/${enc(projectId)}/export`, { signal })
  }
  job(id: string, signal?: AbortSignal): Promise<Job> {
    return this.request('GET', `/api/jobs/${enc(id)}`, {
      schema: import.meta.env.DEV && Job,
      signal,
    })
  }
  cancelJob(id: string): Promise<void> {
    return this.request('POST', `/api/jobs/${enc(id)}/cancel`)
  }

  /* ---------------------------------------------------------------- packs */

  async packs(signal?: AbortSignal): Promise<Packs> {
    const wire = await this.request<PacksWire>('GET', '/api/packs', {
      schema: import.meta.env.DEV && PacksWire,
      signal,
    })
    return normalizePacks(wire)
  }
  syncPacks(): Promise<void> {
    return this.request('POST', '/api/packs/sync')
  }

  /* ---------------------------------------------------------------- music library */

  musicSources(signal?: AbortSignal): Promise<MusicSourceInfo[]> {
    return this.request('GET', '/api/music/sources', {
      schema: import.meta.env.DEV && z.array(MusicSourceInfo),
      signal,
    })
  }
  musicSearch(
    query: Partial<MusicSearchQuery>,
    signal?: AbortSignal,
  ): Promise<{ tracks: LibraryTrack[]; warnings: string[] }> {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') q.set(k, String(v))
    return this.request('GET', `/api/music/search${q.size ? `?${q.toString()}` : ''}`, {
      schema:
        import.meta.env.DEV &&
        z.object({ tracks: z.array(LibraryTrack), warnings: z.array(z.string()) }),
      signal,
    })
  }
  /** Ranked tracks for a reel (the host runs the `music.suggest` job and waits for it). */
  musicSuggest(
    req: MusicSuggestRequest & { projectId?: string },
    signal?: AbortSignal,
  ): Promise<MusicSuggestResult> {
    return this.request('POST', '/api/music/suggest', {
      body: req,
      schema: import.meta.env.DEV && MusicSuggestResult,
      signal,
    })
  }
  /** Downloads + analyses a library track on the host and registers it as an asset. */
  musicImport(trackId: string, length?: number, signal?: AbortSignal): Promise<MusicImportResult> {
    return this.request('POST', '/api/music/import', {
      body: { trackId, ...(length !== undefined ? { length } : {}) },
      schema: import.meta.env.DEV && MusicImportResult,
      signal,
    })
  }
  musicAvailable(signal?: AbortSignal): Promise<LibraryTrack[]> {
    return this.request('GET', '/api/music/available', {
      schema: import.meta.env.DEV && z.array(LibraryTrack),
      signal,
    })
  }
  musicDownloadUrl(trackId: string): string {
    return this.url(`/api/music/tracks/${enc(trackId)}/download`)
  }
  /** Lets the host fetch a song that will be asked for soon. */
  async fetchSongAhead(trackId: string): Promise<void> {
    await fetch(this.musicPreviewUrl(trackId)).catch(() => undefined)
  }
  musicPreviewUrl(trackId: string): string {
    return this.url(`/api/music/tracks/${enc(trackId)}/preview`)
  }

  /* ---------------------------------------------------------------- trends */

  /** Trending Now; `region` ('IE'…; default all blended) and `niche` ('food'…) narrow it. */
  trends(signal?: AbortSignal, opts: { region?: string; niche?: string } = {}): Promise<Trends> {
    const q = new URLSearchParams()
    if (opts.region && opts.region !== 'ALL') q.set('region', opts.region)
    if (opts.niche) q.set('niche', opts.niche)
    const qs = q.toString()
    return this.request('GET', `/api/trends${qs ? `?${qs}` : ''}`, {
      schema: import.meta.env.DEV && Trends,
      signal,
    })
  }
  /** Starts (or joins) a trend refresh job on the host. */
  refreshTrends(): Promise<{ jobId: string }> {
    return this.request('POST', '/api/trends/refresh')
  }
  /** Reel idea for a topic (cached on the host; written by the local LLM when installed). */
  trendIdea(topic: string): Promise<ReelIdea> {
    return this.request('POST', '/api/trends/ideas', {
      body: { topic },
      schema: import.meta.env.DEV && ReelIdea,
    })
  }
  /** Thumbs up/down on a topic or its idea ('clear' takes the vote back). */
  trendFeedback(topic: string, vote: TrendVote | 'clear'): Promise<TrendFeedback> {
    return this.request('POST', '/api/trends/feedback', {
      body: { topic, vote },
      schema: import.meta.env.DEV && TrendFeedback,
    })
  }
  /** Whether a trending sound has an official 30 s preview (Deezer / Apple). */
  soundPreviewInfo(sound: SoundRef, signal?: AbortSignal): Promise<SoundPreviewInfo> {
    return this.request('GET', `/api/trends/sounds/preview-info?${soundQuery(sound)}`, {
      schema: import.meta.env.DEV && SoundPreviewInfo,
      signal,
      // The host may look the song up on the web first.
      timeoutMs: 60_000,
    })
  }
  /** The official preview audio, streamed through the host (playback only, never stored). */
  async soundPreviewAudio(sound: SoundRef, signal?: AbortSignal): Promise<ArrayBuffer> {
    const res = await this.fetchImpl()(
      this.url(`/api/trends/sounds/preview?${soundQuery(sound)}`),
      {
        headers: this.authHeaders(),
        credentials: 'include',
        signal: signal ?? null,
      },
    )
    if (!res.ok) throw new ApiError(res.status, 'This sound has no preview right now')
    return res.arrayBuffer()
  }
  /** Beat grid of a trending sound's preview (or a grid at its BPM). */
  soundBeats(sound: SoundRef & { bpm?: number }, signal?: AbortSignal): Promise<SoundBeats> {
    return this.request('POST', '/api/trends/sounds/beats', {
      body: sound,
      schema: import.meta.env.DEV && SoundBeats,
      signal,
    })
  }
  /** Partial update: auto-publish, niches, source toggles. */
  setTrendSettings(settings: Partial<TrendSettings>): Promise<TrendSettings> {
    return this.request('PUT', '/api/trends/settings', { body: settings })
  }

  /* ---------------------------------------------------------------- host: remote access, updates */

  remote(signal?: AbortSignal): Promise<RemoteAccess> {
    return this.request('GET', '/api/remote', { signal })
  }
  pairRemote(): Promise<RemotePair> {
    return this.request('POST', '/api/remote/pair')
  }
  updates(signal?: AbortSignal): Promise<UpdatesInfo> {
    return this.request('GET', '/api/updates', { signal })
  }
  setUpdates(enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request('PUT', '/api/updates', { body: { enabled } })
  }
  checkUpdates(): Promise<{ started: boolean }> {
    return this.request('POST', '/api/updates/check')
  }

  /* ---------------------------------------------------------------- connection check */

  /** How this device reaches the host, as the host sees it. */
  diagnostics(signal?: AbortSignal): Promise<Diagnostics> {
    return this.request('GET', '/api/diagnostics', { signal })
  }
  /** Times sending `bytes` to the host (discarded there). */
  async probeUpload(bytes: number, signal?: AbortSignal): Promise<Transfer> {
    const body = new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' })
    const started = performance.now()
    const res = await this.request<{ bytes: number }>('POST', '/api/diagnostics/upload', {
      rawBody: body,
      headers: { 'content-type': 'application/octet-stream' },
      signal,
    })
    return { bytes: res.bytes, ms: performance.now() - started }
  }
  /** Times receiving `bytes` of incompressible data from the host. */
  async probeDownload(bytes: number, signal?: AbortSignal): Promise<Transfer> {
    const started = performance.now()
    let res: Response
    try {
      res = await this.fetchImpl()(this.url(`/api/diagnostics/download?bytes=${bytes}`), {
        headers: this.authHeaders(),
        credentials: 'include',
        cache: 'no-store',
        signal: signal ?? null,
      })
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err
      throw new ApiError(0, err instanceof Error ? err.message : 'Network error')
    }
    if (!res.ok) throw new ApiError(res.status, `download test failed (${res.status})`)
    const got = (await res.arrayBuffer()).byteLength
    return { bytes: got, ms: performance.now() - started }
  }

  /* ---------------------------------------------------------------- URLs for media elements */

  mediaUrl(assetId: string, variant: 'proxy' | 'original'): string {
    return this.url(`/api/assets/${enc(assetId)}/${variant}`)
  }
  /** A long sound in pieces of ten seconds, `{n}` counting them (server media/soundPiece.ts). */
  soundUrl(assetId: string): string {
    return this.url(`/api/assets/${enc(assetId)}/sound/{n}`)
  }
  /** A photo in sRGB, its long side at most `side` px (server media/photo.ts). */
  photoUrl(assetId: string, side: 1440 | 2160): string {
    return this.url(`/api/assets/${enc(assetId)}/photo?side=${side}`)
  }
  /** Preview mask of an asset's AI matte; `version` busts the immutable cache on rebuilds. */
  matteUrl(assetId: string, version: number): string {
    return this.url(`/api/assets/${enc(assetId)}/matte?v=${version}`)
  }
  posterUrl(assetId: string): string {
    return this.url(`/api/assets/${enc(assetId)}/poster.jpg?v=${PICTURES}`)
  }
  thumbsUrl(assetId: string): string {
    return this.url(`/api/assets/${enc(assetId)}/thumbs.jpg?v=${PICTURES}`)
  }
  thumbsIndexUrl(assetId: string): string {
    return this.url(`/api/assets/${enc(assetId)}/thumbs.json?v=${PICTURES}`)
  }
  waveformUrl(assetId: string): string {
    return this.url(`/api/assets/${enc(assetId)}/waveform.json`)
  }
  exportFileUrl(jobId: string, download = false): string {
    return this.url(`/api/exports/${enc(jobId)}/file${download ? '?download=1' : ''}`)
  }
  exportPosterUrl(jobId: string): string {
    return this.url(`/api/exports/${enc(jobId)}/poster.jpg`)
  }
  /** Rendered reel cover (job `cover`); `v` busts the cache after a re-render. */
  coverUrl(projectId: string, o: { thumb?: boolean; download?: boolean; v?: number } = {}): string {
    const q = new URLSearchParams()
    if (o.thumb) q.set('size', 'thumb')
    if (o.download) q.set('download', '1')
    if (o.v !== undefined) q.set('v', String(o.v))
    const qs = q.toString()
    return this.url(`/api/projects/${enc(projectId)}/cover.jpg${qs ? `?${qs}` : ''}`)
  }
  /** `.ass` subtitle document for the preview; revision busts the HTTP cache. */
  assUrl(projectId: string, revision: number): string {
    return this.url(`/api/projects/${enc(projectId)}/ass?rev=${revision}`)
  }
  packFileUrl(path: string): string {
    return this.url(`/api/packs/files/${path.split('/').map(enc).join('/')}`)
  }
  /** WebSocket URL; carries the token as a query param because WS cannot send headers. */
  eventsUrl(origin: { protocol: string; host: string } = location): string {
    const base = this.baseUrl || `${origin.protocol}//${origin.host}`
    const url = new URL('/api/events', base)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const token = this.getToken()
    if (token) url.searchParams.set('token', token)
    url.searchParams.set('build', __APP_BUILD__)
    return url.toString()
  }
}
