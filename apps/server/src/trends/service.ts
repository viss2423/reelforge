/**
 * The trend engine, in three loops (see README "Freshness"):
 *
 * 1. **Fetch** (every 10-minute tick): each source when schedule.ts says so (left alone after
 *    a change, asked more often near the next one), per configured region, into the SQLite
 *    snapshot store. No LLM, a few small HTTP requests at most.
 * 2. **Re-rank** (every tick that brought new data): signals per region and blended,
 *    reel filter (rules, plus the LLM's cached verdicts), niches, velocity and New / Rising /
 *    Peaking / Fading labels, decay of items that left the charts, pack scores (overlay).
 *    Also the recipes of the formats going round
 *    (formats.ts). No LLM call; milliseconds.
 * 3. **Generate** (jobs, low priority, AI resource class): the daily full run at the quiet
 *    hour (LLM news screen of the top topics, remixes + four LLM calls + ideas for the top 3
 *    topics) and up to three
 *    single-call micro-runs a day for items that just turned Rising. Hooks for any other
 *    topic are written lazily when its card opens (`ideaFor`).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  type MusicMood,
  PackManifest,
  RECIPE_UNSEEN,
  readRecipes,
  recipeHeat,
  type TemplatePreset,
  type TrendRecipe,
  type TrendSoundProfile,
} from '@reelforge/core'
import type { JobDefinition, Logger } from '../contracts.ts'
import type { JobQueue } from '../jobs/queue.ts'
import { activeLocalDir, localPacksRoot, readLocalPack } from '../packs/local.ts'
import type { PacksService } from '../packs/service.ts'
import { LIVE_PACK, buildCatalogue } from './catalogue.ts'
import { blockReason, nichesOf } from './classify.ts'
import { GETSONGBPM_CREDIT, enrichSounds } from './enrich.ts'
import { extractDetailed, normalize, topOf, type SourceBatch } from './extract.ts'
import {
  FOR_YOU_AFFINITY,
  affinityFactor,
  affinityOf,
  castVote,
  clampVotes,
  hiddenTopics,
  nicheAffinity,
  type TopicVote,
  type Vote,
} from './feedback.ts'
import {
  fallbackIdea,
  llmGenerate,
  matchesSocialTopic,
  microGenerate,
  reelIdeas,
  remixTemplates,
  socialTemplates,
  soundsOf,
  type Generated,
  type Origin,
  type ReelIdea,
} from './generate.ts'
import { mergeRecipes, type Seen } from './formats.ts'
import { HttpError, PoliteHttp } from './http.ts'
import { applyLifecycle, type LiveSignal } from './lifecycle.ts'
import type { LlmPort } from './llm-port.ts'
import { buildLivePack, type LiveCollection, type NewItems } from './livepack.ts'
import { publishLivePack, type Exec, type PublishResult } from './publish.ts'
import { reelFirst, withPlatforms } from './platform-mix.ts'
import { rankItems } from './rank.ts'
import { sameList, withMoves } from './rise.ts'
import { cadenceOf, nextCheck } from './schedule.ts'
import { applyScreen, pruneScreen, screenSignals, type ScreenCache } from './screen.ts'
import { type Batch, SnapshotStore } from './snapshots.ts'
import { ALL_SOURCES } from './sources/index.ts'
import { DEFAULT_REGIONS, type RegionWeight } from './sources/regions.ts'
import { feelKnown, SoundPreviews, soundFeel, soundProfile } from './sounds.ts'
import {
  NICHES,
  type Lifecycle,
  type Niche,
  type Platform,
  type SourceKeys,
  type SourceStatus,
  type TrendSignal,
  type TrendSource,
} from './types.ts'

/** Trending sounds shown. */
const SOUNDS = 40

export interface TrendsConfig {
  enabled: boolean
  /** Countries to follow with their weights (TRENDS_REGIONS, default IE 0.5, GB 0.3, US 0.2). */
  regions: RegionWeight[]
  /** Local hour (0-23) for the daily run. */
  hour: number
  youtubeKey?: string | undefined
  redditId?: string | undefined
  redditSecret?: string | undefined
  lastfmKey?: string | undefined
  getsongbpmKey?: string | undefined
  pinterestToken?: string | undefined
  instagramToken?: string | undefined
  instagramUserId?: string | undefined
  /** X API bearer token (pay-per-use) for the official X trends source. */
  xBearerToken?: string | undefined
  /** PUBLISH_TRENDS=github → auto-publish defaults to on (the UI toggle overrides). */
  publish: 'github' | undefined
  publishMode: 'pr' | 'main'
  publishRepo?: string | undefined
  /**
   * TRENDS_SOUND_PREVIEW=1: stream Deezer's 30 s preview clips in sync with the edit. Off by
   * default — Deezer's API terms (approved developers only, no combining content with
   * audiovisual images) do not cover it; see music/README.md "Trending sounds".
   */
  soundPreview?: boolean
}

export interface GeneratedItemInfo {
  ref: string
  collection: LiveCollection
  name: string
  trend: string
  kind: Origin['kind']
  createdAt: string
  /** Made by a micro-run for a Rising item (vs the daily run). */
  micro?: boolean
}

export interface MicroBudget {
  /** Local date (YYYY-MM-DD) the count is for. */
  day: string
  count: number
  /** Of those, how many went to a song. */
  sounds?: number
  lastAt?: string
  /** `kind:text` → ISO time it was generated for (not regenerated for 72 h). */
  done: Record<string, string>
}

export interface TrendsState {
  generatedAt?: string
  lastAttemptAt?: string
  lastError?: string
  /** Last cheap re-rank (every tick that brought new source data). */
  rerankedAt?: string
  sources: SourceStatus[]
  /** Blended across regions (ALL), with lifecycle labels. */
  signals: LiveSignal[]
  /** The formats going round, as data the app can cut with. */
  recipes?: TrendRecipe[]
  /** Per region. */
  byRegion?: Record<string, LiveSignal[]>
  /** Topics dropped as not reel material (latest re-rank). */
  filtered?: Array<{ text: string; reason: string; source: string }>
  /** The LLM's news screen of top topics/hashtags (`kind:text` → verdict, 30 days). */
  screened?: ScreenCache
  scores: Array<[string, number]>
  items: GeneratedItemInfo[]
  /** Hashtags the LLM suggested in the last daily run. */
  llmHashtags?: string[]
  hashtags: string[]
  ideas: ReelIdea[]
  llm: { used: boolean; tokensPerSecond?: number; errors?: string[] }
  dropped: Array<{ ref: string; reason: string }>
  ms?: Record<string, number>
  publish?: { at: string; status: string; url?: string; error?: string }
  micro?: MicroBudget
  /** The owner's thumbs up/down on topics and their ideas (see feedback.ts). */
  feedback?: TopicVote[]
}

export interface TrendsSettings {
  autoPublish: boolean
  /** Niches the owner makes reels in: their topics are boosted ("For you"). */
  niches?: Niche[]
  /** Sources switched off in Settings → Trends. */
  disabledSources?: string[]
  /** Opt-in sources switched on (Instagram trending audio). */
  enabledOptIn?: string[]
}

export interface TrendsServiceOptions {
  dataRoot: string
  packs: PacksService
  config: TrendsConfig
  /** Interactive LLM: ideas for one topic on demand. */
  llm: LlmPort
  /**
   * LLM for the daily run and micro-runs (default `llm`): a multi-slot instance, so the daily
   * run's independent calls decode together. It leaves memory a minute after a run nobody
   * asked for; the interactive one stays, up to half an hour, for the next question.
   */
  batchLlm?: LlmPort
  /** Is the host on mains power? Micro-runs wait for it (default: yes). */
  mains?: () => Promise<boolean>
  log: Logger
  ffmpeg: string
  userAgent: string
  settings: { get(): TrendsSettings | undefined; set(v: TrendsSettings): void }
  sources?: readonly TrendSource[]
  fetch?: typeof fetch
  http?: PoliteHttp
  exec?: Exec
  clock?: () => Date
  /** Unit tests: no FFmpeg thumbnails. */
  skipThumbs?: boolean
  /** SQLite file for snapshots (tests: ':memory:'). */
  snapshotsFile?: string
  /** Unit tests: the rename that replaces state.json (default `fs.rename`). */
  rename?: (from: string, to: string) => Promise<void>
}

const HOUR = 3_600_000
const STALE_MS = 24 * HOUR
/** Ideas written ahead by the daily run; any other topic's hooks are written on demand. */
const PREFETCH_IDEAS = 3
const MAX_IDEAS = 60
/** Micro-runs: at most this many a day, this far apart, never the same trend within 72 h. */
export const MICRO_PER_DAY = 3
const MICRO_GAP_MS = 2 * HOUR
const MICRO_REPEAT_MS = 72 * HOUR
/** Charts always have a climbing song: it must not use up the day before a format rises. */
const MICRO_SOUNDS = 1
/** A climb between two lists is news for this long. */
const MOVE_FRESH_MS = 48 * HOUR
/** Personalised feed: topics in the owner's niches count this much more. */
const NICHE_BOOST = 1.6
/** Topics shown on Trending Now (and the window the daily run picks its ideas from). */
const TOPICS_SHOWN = 20
/** How long a source's last batch keeps counting when the source stops answering. */
const BATCH_MAX_AGE = 7 * 24 * HOUR

/** state.json renames refused for a moment (Windows: antivirus, indexer) are retried. */
const RENAME_RETRIES = 4

const emptyState = (): TrendsState => ({
  sources: [],
  signals: [],
  scores: [],
  items: [],
  hashtags: [],
  ideas: [],
  llm: { used: false },
  dropped: [],
})

const localDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export class TrendsService {
  readonly #o: TrendsServiceOptions
  readonly #dir: string
  readonly #http: PoliteHttp
  #store: SnapshotStore | undefined
  #state: TrendsState = emptyState()
  #running: Promise<TrendsState> | undefined
  #fetching: Promise<number> | undefined
  #ticking = false
  #timer: ReturnType<typeof setInterval> | undefined
  #queue: JobQueue | undefined
  readonly #errors = new Map<string, string>()
  /** Official 30 s previews of trending sounds (streamed for playback only). */
  readonly previews: SoundPreviews

  constructor(opts: TrendsServiceOptions) {
    this.#o = opts
    this.previews = new SoundPreviews({
      userAgent: opts.userAgent,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    })
    this.#dir = path.join(opts.dataRoot, 'trends')
    this.#http =
      opts.http ??
      new PoliteHttp({
        cacheDir: path.join(this.#dir, 'cache'),
        userAgent: opts.userAgent,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
      })
  }

  get state(): TrendsState {
    return this.#state
  }

  get running(): boolean {
    return this.#running !== undefined
  }

  get regions(): RegionWeight[] {
    return this.#o.config.regions.length ? this.#o.config.regions : [...DEFAULT_REGIONS]
  }

  get #sources(): readonly TrendSource[] {
    return this.#o.sources ?? ALL_SOURCES
  }

  #now(): Date {
    return this.#o.clock?.() ?? new Date()
  }

  get #keys(): SourceKeys {
    const c = this.#o.config
    return {
      youtube: c.youtubeKey,
      redditId: c.redditId,
      redditSecret: c.redditSecret,
      lastfm: c.lastfmKey,
      getsongbpm: c.getsongbpmKey,
      pinterest: c.pinterestToken,
      instagramToken: c.instagramToken,
      instagramUserId: c.instagramUserId,
      xBearer: c.xBearerToken,
    }
  }

  #snapshots(): SnapshotStore {
    this.#store ??= new SnapshotStore(
      this.#o.snapshotsFile ?? path.join(this.#dir, 'snapshots.sqlite'),
    )
    return this.#store
  }

  settings(): Required<TrendsSettings> {
    const s = this.#o.settings.get()
    const sourceIds = new Set(this.#sources.map((src) => src.id))
    return {
      autoPublish: s?.autoPublish ?? this.#o.config.publish === 'github',
      niches: (s?.niches ?? []).filter((n) => (NICHES as readonly string[]).includes(n)),
      disabledSources: (s?.disabledSources ?? []).filter((id) => sourceIds.has(id)),
      enabledOptIn: (s?.enabledOptIn ?? []).filter((id) => sourceIds.has(id)),
    }
  }

  /** Merges a partial settings change; source toggles take effect on the next tick. */
  setSettings(next: Partial<TrendsSettings>): Required<TrendsSettings> {
    const merged = { ...this.settings(), ...next }
    this.#o.settings.set(merged)
    return this.settings()
  }

  /** Whether a source is switched on (opt-in sources must be switched on explicitly). */
  sourceOn(src: TrendSource): boolean {
    const s = this.settings()
    return src.optIn ? s.enabledOptIn.includes(src.id) : !s.disabledSources.includes(src.id)
  }

  // Keep the on-disk pack separate. Only its original entries can ever be
  // carried into a future build or published by the daily job.
  #diskLive: PackManifest | undefined
  #social: TemplatePreset[] = []
  #viewOfLive(signals: readonly TrendSignal[]): PackManifest | undefined {
    if (!this.#o.config.enabled) return this.#diskLive
    // A new installation may have fresh signals before its first pack build.
    // These timing-only templates require no generated files or model.
    const live =
      this.#diskLive ??
      this.#o.packs.base.manifests.find((m) => m.id === LIVE_PACK) ??
      PackManifest.parse({
        id: LIVE_PACK,
        name: 'Social formats',
        version: '1',
        curatedAt: this.#now().toISOString().slice(0, 10),
      })
    const active = new Set(this.#sources.filter((s) => this.sourceOn(s)).map((s) => s.id))
    const taken = new Set(
      [...live.templates, ...live.textPresets, ...live.captionStyles].map((t) => t.id),
    )
    this.#social = socialTemplates(
      this.#o.packs.base.manifests,
      signals.filter((s) => s.sources.some((id) => active.has(id) && id.endsWith('-roundup'))),
      taken,
      this.#now(),
    )
    return this.#social.length
      ? { ...live, templates: [...this.#social, ...live.templates] }
      : this.#diskLive
  }

  /** Loads persisted state and the last live pack into the packs overlay. */
  async init(): Promise<void> {
    try {
      this.#state = {
        ...emptyState(),
        ...(JSON.parse(await readFile(path.join(this.#dir, 'state.json'), 'utf8')) as TrendsState),
      }
    } catch {
      this.#state = emptyState()
    }
    this.#state.recipes = readRecipes(this.#state.recipes)
    // Installed hosts can have persisted signals and generated copy from retired feeds.
    const sourceIds = new Set(this.#sources.map((s) => s.id))
    const screened = pruneScreen(this.#state.screened, this.#now())
    const rejected = new Set<string>()
    const keepSignal = (s: LiveSignal): boolean => {
      const supported = s.sources.every((id) => id === 'calendar' || sourceIds.has(id))
      const news =
        (s.kind === 'topic' || s.kind === 'hashtag') &&
        (blockReason(s.text) || screened[`${s.kind}:${s.text}`]?.keep === false)
      if (!supported || news) rejected.add(normalize(s.text))
      return supported && !news
    }
    this.#state.signals = this.#state.signals.filter(keepSignal)
    for (const [region, signals] of Object.entries(this.#state.byRegion ?? {}))
      this.#state.byRegion![region] = signals.filter(keepSignal)
    if (this.#state.sources.some((s) => !sourceIds.has(s.id)) || rejected.size) {
      this.#state.sources = this.#state.sources.filter((s) => sourceIds.has(s.id))
      this.#state.items = this.#state.items.filter((s) => !rejected.has(normalize(s.trend)))
      this.#state.ideas = this.#state.ideas.filter((s) => !rejected.has(normalize(s.topic)))
      this.#state.hashtags = topOf(this.#state.signals, 'hashtag', 20).map((s) => s.text)
      delete this.#state.llmHashtags
      delete this.#state.rerankedAt
    }
    if (this.#state.feedback) this.#state.feedback = clampVotes(this.#state.feedback, this.#now())
    const dir = await activeLocalDir(localPacksRoot(this.#o.dataRoot))
    const manifest = dir ? await readLocalPack(dir, LIVE_PACK, this.#o.log) : undefined
    this.#diskLive = manifest
    const social: TrendSignal[] = this.#state.signals.filter((s) => !s.decaying)
    if (this.#o.config.enabled) {
      // Re-read cached roundup entries with the current parser, even when an
      // older release kept only format keywords. No network, model or publish.
      const now = this.#now()
      try {
        const batches = this.#snapshots()
          .latestBatches()
          .filter(
            (b) =>
              b.region === 'GLOBAL' &&
              b.source.endsWith('-roundup') &&
              sourceIds.has(b.source) &&
              this.#answered(b, now.getTime()),
          )
        const topics = new Set(social.filter((s) => s.kind === 'topic').map((s) => s.text))
        const cached = applyScreen(extractDetailed(batches, now), screened).signals
        social.push(...cached.filter((s) => s.kind === 'topic' && !topics.has(s.text)))
      } catch (err) {
        this.#o.log.warn({ err }, 'cached social formats unavailable')
      }
    }
    this.#o.packs.setOverlay(
      {
        manifest: this.#viewOfLive(social),
        dir: manifest && dir ? path.join(dir, LIVE_PACK) : undefined,
        scores: new Map(this.#state.scores),
      },
      false,
    )
  }

  /** Saves queue one behind another: the re-rank timer and a refresh job can both save. */
  #saving: Promise<void> = Promise.resolve()

  /** Windows can refuse a rename for a moment (an open handle, antivirus): retry briefly. */
  async #rename(from: string, to: string): Promise<void> {
    const mv = this.#o.rename ?? rename
    for (let i = 0; ; i++) {
      try {
        return await mv(from, to)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (i >= RENAME_RETRIES || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY'))
          throw err
        // oxlint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 20 * (i + 1)))
      }
    }
  }

  #save(): Promise<void> {
    const run = this.#saving.then(async () => {
      await mkdir(this.#dir, { recursive: true })
      const file = path.join(this.#dir, 'state.json')
      // Serialised when it runs, so it writes the latest state.
      await writeFile(`${file}.tmp`, JSON.stringify(this.#state))
      await this.#rename(`${file}.tmp`, file)
    })
    this.#saving = run.catch(() => undefined)
    return run
  }

  /** Whether the last successful full run is older than 24 h (or never happened). */
  stale(now = this.#now()): boolean {
    const at = this.#state.generatedAt ? Date.parse(this.#state.generatedAt) : Number.NaN
    return !Number.isFinite(at) || now.getTime() - at > STALE_MS
  }

  /* ------------------------------------------------------------------ scheduling */

  #activeJobId: string | undefined

  /** Enqueues a full refresh job unless one is active. Returns its id. */
  enqueue(): string | undefined {
    const q = this.#queue
    if (!q) return undefined
    if (this.#activeJobId && q.active(this.#activeJobId)) return this.#activeJobId
    this.#activeJobId = q.enqueue('trends', { mode: 'full' } satisfies TrendsJobPayload).id
    return this.#activeJobId
  }

  /** Whether exports or other AI jobs are busy (generation waits for a quiet moment). */
  #busy(): boolean {
    const s = this.#queue?.stats()
    if (!s) return true
    return s['gpu-encode'].running + s['gpu-encode'].queued + s.ai.running + s.ai.queued > 0
  }

  /**
   * Decides whether to start a full run now: when stale (startup / missed day) or at the
   * quiet hour on a day without a run, and only while no export or AI job is running.
   */
  shouldRun(now = this.#now()): boolean {
    if (!this.#o.config.enabled || this.#running || this.#busy()) return false
    if (this.stale(now)) {
      // Back off for an hour after a failed attempt so a dead network is not hammered.
      const last = this.#state.lastAttemptAt ? Date.parse(this.#state.lastAttemptAt) : 0
      return now.getTime() - last > HOUR
    }
    const last = this.#state.generatedAt ? new Date(this.#state.generatedAt) : undefined
    const ranToday = last !== undefined && last.toDateString() === now.toDateString()
    return now.getHours() === this.#o.config.hour && !ranToday
  }

  /** Next planned full run time (ISO), for the UI. */
  nextRunAt(now = this.#now()): string {
    if (this.stale(now)) return now.toISOString()
    const next = new Date(now)
    next.setHours(this.#o.config.hour, 0, 0, 0)
    if (
      next <= now ||
      (this.#state.generatedAt &&
        new Date(this.#state.generatedAt).toDateString() === next.toDateString())
    )
      next.setDate(next.getDate() + 1)
    return next.toISOString()
  }

  /**
   * Connects the job queue and starts the scheduler: first tick `delayMs` after boot (so a
   * stale engine refreshes soon after startup without slowing it), then every `checkMs`.
   */
  start(
    queue: JobQueue,
    opts: { schedule?: boolean; checkMs?: number; delayMs?: number } = {},
  ): void {
    const { schedule = true, checkMs = 10 * 60_000, delayMs = 90_000 } = opts
    this.#queue = queue
    this.stop()
    if (!this.#o.config.enabled || !schedule) return
    const tick = (): void => {
      this.tick().catch((err: unknown) => this.#o.log.warn({ err }, 'trend tick failed'))
    }
    const first = setTimeout(() => {
      tick()
      this.#timer = setInterval(tick, checkMs)
      this.#timer.unref()
    }, delayMs)
    first.unref()
    this.#timer = first as unknown as ReturnType<typeof setInterval>
  }

  stop(): void {
    clearTimeout(this.#timer)
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  async idle(): Promise<void> {
    await this.#running?.catch(() => undefined)
    await this.#fetching?.catch(() => undefined)
  }

  /** Closes the snapshot database (server shutdown / tests). */
  async close(): Promise<void> {
    this.stop()
    await this.idle()
    this.#store?.close()
    this.#store = undefined
  }

  /**
   * One scheduler tick: fetch the sources that are due, re-rank when anything new arrived
   * (no LLM), then start the daily run when it is time, else maybe one micro-run.
   */
  async tick(signal: AbortSignal = new AbortController().signal): Promise<void> {
    if (!this.#o.config.enabled || this.#ticking) return
    this.#ticking = true
    try {
      const fetched = await this.fetchDue(signal)
      if (fetched > 0 || !this.#state.rerankedAt) await this.rerank(signal)
      if (this.shouldRun()) this.enqueue()
      else if (this.nextMicroTrend() && (await (this.#o.mains?.() ?? true))) this.#maybeMicro()
    } finally {
      this.#ticking = false
    }
  }

  /* ------------------------------------------------------------------ fetch loop */

  /** (source, region) pairs to fetch, given the configured regions. */
  #targets(): Array<{ src: TrendSource; region: string }> {
    const out: Array<{ src: TrendSource; region: string }> = []
    for (const src of this.#sources) {
      if (!src.regional) out.push({ src, region: 'GLOBAL' })
      else
        for (const r of this.regions)
          if (!src.supports || src.supports(r.code)) out.push({ src, region: r.code })
    }
    return out
  }

  /**
   * Fetches every enabled source whose cadence says it is due (all of them with `force`),
   * records the lists that changed, and returns how many did. Single-flight.
   */
  fetchDue(signal: AbortSignal, force = false): Promise<number> {
    this.#fetching ??= this.#fetchDue(signal, force).finally(() => {
      this.#fetching = undefined
    })
    return this.#fetching
  }

  /** Whether a source still stands behind its last list (it answered within the week). */
  #answered(b: Batch, t: number, checks = this.#snapshots().checks([])): boolean {
    return t - (checks.get(`${b.source}@${b.region}`)?.okAt ?? b.at) <= BATCH_MAX_AGE
  }

  async #fetchDue(signal: AbortSignal, force: boolean): Promise<number> {
    const keys = this.#keys
    const store = this.#snapshots()
    const now = this.#now()
    const t = now.getTime()
    const latest = store.latestBatches()
    const checks = store.checks(latest)
    const had = new Map(latest.map((b) => [`${b.source}@${b.region}`, b]))
    const due = this.#targets().filter(({ src, region }) => {
      if (!this.sourceOn(src) || src.disabledReason({ keys })) return false
      const k = `${src.id}@${region}`
      const check = checks.get(k)
      // Asking by hand does not shorten the rest a failing source gets.
      if (force && !check?.fails) return true
      // A few minutes of slack so a 1 h source is not pushed to the next tick each time.
      return t >= nextCheck(k, src, check) - 5 * 60_000
    })
    // Sources in parallel; regions of one source in sequence (one host at a time anyway).
    const bySource = new Map<string, Array<{ src: TrendSource; region: string }>>()
    for (const d of due) bySource.set(d.src.id, [...(bySource.get(d.src.id) ?? []), d])
    let fetched = 0
    await Promise.all(
      [...bySource.values()].map(async (list) => {
        for (const { src, region } of list) {
          const k = `${src.id}@${region}`
          const before = checks.get(k)
          try {
            // oxlint-disable-next-line no-await-in-loop
            const items = await src.fetch({
              get: (url, opts) =>
                this.#http.get(url, {
                  signal,
                  ...opts,
                  // The last good list is in the store; what is wanted here is the failure.
                  strict: true,
                  // The scheduler owns the cadence, so a source that is due is really asked (a
                  // manual refresh accepts copies up to an hour old).
                  ...(opts?.ttlMs !== undefined
                    ? {
                        ttlMs: force
                          ? Math.min(opts.ttlMs, HOUR)
                          : // Details of a song keep their own, longer time.
                            opts.ttlMs > src.ttlMs
                            ? opts.ttlMs
                            : 0,
                      }
                    : {}),
                }),
              fetch: this.#o.fetch ?? fetch,
              signal,
              now,
              region,
              keys,
            })
            // A feed that had items and now answers with none is broken or restricted (the
            // Deezer chart went empty in Dec 2026): keep the last good copy, which ages out
            // after BATCH_MAX_AGE, and say so in Settings instead of reporting "ok, 0 items".
            const old = had.get(k)
            if (!items.length && old?.items.length)
              throw new Error('answered with no items; using the last good copy')
            const changed = !old || !sameList(items, old.items)
            if (changed) {
              // Two lists are only compared when one follows the other.
              const next = old && t - old.at <= 2 * cadenceOf(src).changesMs
              store.recordBatch({
                source: src.id,
                region,
                at: t,
                items: next ? withMoves(items, old.items) : items,
              })
              fetched++
            }
            const changedAt = changed ? t : (before?.changedAt ?? t)
            store.setCheck(src.id, region, { at: t, okAt: t, changedAt, fails: 0, notBefore: 0 })
            this.#errors.delete(k)
          } catch (err) {
            if (signal.aborted) throw err
            this.#o.log.warn({ source: src.id, region, err }, 'trend source failed')
            store.setCheck(src.id, region, {
              at: t,
              okAt: before?.okAt ?? 0,
              changedAt: before?.changedAt ?? 0,
              fails: (before?.fails ?? 0) + 1,
              notBefore: (err instanceof HttpError && err.notBefore) || 0,
            })
            this.#errors.set(k, (err as Error).message)
          }
        }
      }),
    )
    this.#state.sources = this.#statuses(now)
    return fetched
  }

  /** Per-source status from the snapshot store and the last errors. */
  #statuses(now: Date): SourceStatus[] {
    const keys = this.#keys
    const batches = this.#snapshots().latestBatches()
    const checks = this.#snapshots().checks(batches)
    const targets = this.#targets()
    return this.#sources.map((src) => {
      const base: SourceStatus = {
        id: src.id,
        name: src.name,
        state: 'disabled',
        items: 0,
        ...(src.optIn ? { optIn: true } : {}),
        ...(src.credit ? { credit: src.credit } : {}),
        ...(src.platform ? { platform: src.platform } : {}),
        ...(src.terms ? { terms: src.terms } : {}),
      }
      const reason = src.disabledReason({ keys })
      if (!this.sourceOn(src))
        return { ...base, off: true, error: src.optIn ? 'Off (opt-in)' : 'Switched off' }
      if (reason) return { ...base, error: reason }
      const regions = targets.filter((x) => x.src.id === src.id).map((x) => x.region)
      const mine = batches.filter((b) => b.source === src.id && regions.includes(b.region))
      const errs = regions.flatMap((r) => this.#errors.get(`${src.id}@${r}`) ?? [])
      const checked = Math.max(
        0,
        ...mine.map((b) => checks.get(`${b.source}@${b.region}`)?.okAt ?? b.at),
      )
      const nextAt = Math.min(
        ...regions.map((r) => {
          const k = `${src.id}@${r}`
          return Math.max(now.getTime(), nextCheck(k, src, checks.get(k)))
        }),
      )
      const items = mine.reduce((n, b) => n + b.items.length, 0)
      // Answered, but with nothing: not healthy, whatever the HTTP status said.
      const empty = mine.length > 0 && items === 0
      return {
        ...base,
        state: mine.length && !empty ? 'ok' : errs.length || empty ? 'error' : 'disabled',
        items,
        regions,
        ...(checked ? { checkedAt: new Date(checked).toISOString() } : {}),
        ...(Number.isFinite(nextAt) ? { nextAt: new Date(nextAt).toISOString() } : {}),
        ...(errs.length
          ? { error: errs[0] }
          : empty
            ? { error: 'Answered with no items' }
            : mine.length
              ? {}
              : { error: 'Not fetched yet' }),
      }
    })
  }

  /* ------------------------------------------------------------------ re-rank loop */

  /** Batches feeding a scope, scaled by region weight. */
  #batchesFor(scope: string, batches: ReturnType<SnapshotStore['latestBatches']>): SourceBatch[] {
    const regions = this.regions
    const top = Math.max(...regions.map((r) => r.weight))
    const out: SourceBatch[] = []
    for (const b of batches) {
      if (b.region === 'GLOBAL') out.push({ source: b.source, items: b.items, factor: 0.6 })
      else if (scope === 'ALL') {
        const r = regions.find((x) => x.code === b.region)
        if (r) out.push({ source: b.source, items: b.items, factor: r.weight / top })
      } else if (b.region === scope) out.push({ source: b.source, items: b.items, factor: 1 })
    }
    return out
  }

  /**
   * Cheap re-rank, no LLM: signals per scope (ALL + each region) from the newest batches,
   * reel filter + niches, sound enrichment, lifecycle + decay, pack scores. Returns the
   * blended signals.
   */
  async rerank(signal: AbortSignal = new AbortController().signal): Promise<LiveSignal[]> {
    const now = this.#now()
    const t = now.getTime()
    const store = this.#snapshots()
    const on = new Set(this.#sources.filter((s) => this.sourceOn(s)).map((s) => s.id))
    const regionCodes = new Set(this.regions.map((r) => r.code))
    const latest = store.latestBatches()
    const checks = store.checks(latest)
    const batches = latest
      .filter(
        (b) =>
          on.has(b.source) &&
          (b.region === 'GLOBAL' || regionCodes.has(b.region)) &&
          this.#answered(b, t, checks),
      )
      .map((b) =>
        t - b.at <= MOVE_FRESH_MS
          ? b
          : { ...b, items: b.items.map((i) => ({ ...i, moved: undefined, climb: undefined })) },
      )
    const scopes = ['ALL', ...this.regions.map((r) => r.code)]
    // The rules first (classify.ts), then what the model already judged to be news.
    const screened = pruneScreen(this.#state.screened, now)
    const extracted = new Map(
      scopes.map((s) => [
        s,
        applyScreen(extractDetailed(this.#batchesFor(s, batches), now), screened),
      ]),
    )
    // Tempo/key/tags for the blended top sounds (cached for weeks), copied to every scope.
    const all = extracted.get('ALL')!
    await enrichSounds(
      {
        get: (url, opts) => this.#http.get(url, { signal, ...opts }),
        keys: this.#keys,
      },
      all.signals,
    ).catch((err: unknown) => {
      if (signal.aborted) throw err
    })
    const meta = new Map(
      all.signals.filter((s) => s.kind === 'sound' && s.meta).map((s) => [s.text, s.meta!]),
    )
    const live = new Map<string, LiveSignal[]>()
    for (const scope of scopes) {
      const { signals, filtered } = extracted.get(scope)!
      for (const s of signals) if (s.kind === 'sound' && meta.has(s.text)) s.meta = meta.get(s.text)
      const rejected = new Set(filtered.map((f) => f.text))
      const seen = store.seen(scope, t - 14 * 24 * HOUR)
      for (const [key, row] of seen) {
        const s = row.signal
        if (
          s.sources.some((id) => id !== 'calendar' && !on.has(id)) ||
          ((s.kind === 'topic' || s.kind === 'hashtag') &&
            (rejected.has(s.text) || blockReason(s.text) || screened[key]?.keep === false))
        )
          seen.delete(key)
      }
      const result = applyLifecycle(signals, store.history(scope, t - 3 * 24 * HOUR), seen, t)
      live.set(scope, result)
      store.markSeen(scope, t, perKind(signals, 60))
      if (t - store.lastHistoryAt(scope) >= 55 * 60_000)
        store.recordSignals(
          scope,
          t,
          result.filter((s) => !s.decaying),
        )
    }
    store.prune(t)

    const signals = live.get('ALL')!
    // Ideas are made once a day; one whose topic the reel filter now drops (an obituary or a
    // crime the bare title hid) goes at the next re-rank instead of staying up all day.
    const condemned = new Set(all.filtered.map((f) => normalize(f.text)))
    this.#state.ideas = this.#state.ideas.filter((i) => !condemned.has(normalize(i.topic)))
    this.#state.items = this.#state.items.filter((i) => !condemned.has(normalize(i.trend)))
    const base = this.#o.packs.base
    const scores = rankItems(
      base.manifests.filter((m) => m.id !== LIVE_PACK),
      signals,
      now,
    )
    const overlay = this.#o.packs.overlay
    const changed =
      !overlay.scores ||
      overlay.scores.size !== scores.size ||
      [...scores].some(([k, v]) => overlay.scores?.get(k) !== v)
    const previous = JSON.stringify(this.#social)
    const manifest = this.#viewOfLive(signals.filter((s) => !s.decaying))
    if (changed || previous !== JSON.stringify(this.#social))
      this.#o.packs.setOverlay({ manifest, dir: overlay.dir, scores })
    this.#state = {
      ...this.#state,
      rerankedAt: now.toISOString(),
      signals: signals.slice(0, 200),
      recipes: this.#recipesOf(batches, new Set(all.filtered.map((f) => f.text)), t),
      byRegion: Object.fromEntries(
        this.regions.map((r) => [r.code, (live.get(r.code) ?? []).slice(0, 150)]),
      ),
      filtered: all.filtered.slice(0, 40),
      scores: [...scores],
      hashtags: [
        ...new Set([
          ...(this.#state.llmHashtags ?? []),
          ...topOf(signals, 'hashtag', 20).map((s) => s.text),
        ]),
      ].slice(0, 30),
      sources: this.#statuses(now),
    }
    await this.#save()
    return signals
  }

  /** The recipes of the formats on the current lists, and of those that left them lately. */
  #recipesOf(batches: readonly Batch[], filtered: ReadonlySet<string>, t: number): TrendRecipe[] {
    const seen: Seen[] = batches.flatMap((b) =>
      b.items
        .filter((i) => {
          const key = normalize(i.title)
          return (
            i.format && !filtered.has(key) && this.#state.screened?.[`topic:${key}`]?.keep !== false
          )
        })
        .map((item) => ({ source: b.source, item })),
    )
    // One that only sources now switched off reported goes with them.
    const pages = new Set(this.#sources.filter((s) => this.sourceOn(s)).map((s) => s.credit?.url))
    return mergeRecipes(this.#state.recipes ?? [], seen).filter(
      (r) => t - Date.parse(r.lastSeen) < RECIPE_UNSEEN && r.evidence.some((e) => pages.has(e.url)),
    )
  }

  /* ------------------------------------------------------------------ micro-runs */

  #budget(now: Date): MicroBudget {
    const day = localDay(now)
    const b = this.#state.micro
    return b && b.day === day ? b : { day, count: 0, done: b?.done ?? {} }
  }

  /**
   * The next Rising item in the owner's top region worth a micro-run, if the budget allows:
   * ≤ 3 a day, ≥ 2 h apart, not one generated for in the last 72 h, not one the daily run
   * already made items for. Formats and topics before songs, and at most one song a day.
   */
  nextMicroTrend(now = this.#now()): LiveSignal | undefined {
    const budget = this.#budget(now)
    if (budget.count >= MICRO_PER_DAY) return undefined
    if (budget.lastAt && now.getTime() - Date.parse(budget.lastAt) < MICRO_GAP_MS) return undefined
    const top = this.regions[0]?.code ?? 'ALL'
    const pool = this.#state.byRegion?.[top] ?? this.#state.signals
    const made = new Set(this.#state.items.map((i) => normalize(i.trend)))
    const hidden = hiddenTopics(this.#state.feedback ?? [])
    const songs = (budget.sounds ?? 0) < MICRO_SOUNDS
    const next = (s: LiveSignal): boolean => {
      if (s.lifecycle !== 'rising' || s.decaying) return false
      if (hidden.has(normalize(s.text))) return false
      if (s.kind !== 'topic' && s.kind !== 'sound' && s.kind !== 'format') return false
      const done = budget.done[`${s.kind}:${s.text}`]
      if (done && now.getTime() - Date.parse(done) < MICRO_REPEAT_MS) return false
      return !made.has(normalize(s.text))
    }
    return (
      pool.find((s) => s.kind !== 'sound' && next(s)) ??
      (songs ? pool.find((s) => s.kind === 'sound' && next(s)) : undefined)
    )
  }

  #maybeMicro(): void {
    const q = this.#queue
    if (!q || this.#running || this.#busy() || this.stale()) return
    const trend = this.nextMicroTrend()
    if (!trend) return
    q.enqueue('trends', {
      mode: 'micro',
      kind: trend.kind,
      text: trend.text,
    } satisfies TrendsJobPayload)
  }

  /**
   * One micro-run for a Rising item: a single LLM call (one template, three hooks, one
   * caption style) plus a beat remix when it is a sound; LLM-free remix/idea without a model.
   */
  micro(
    trend: { kind: TrendSignal['kind']; text: string },
    signal: AbortSignal = new AbortController().signal,
    progress: (p: number, msg?: string) => void = () => {},
  ): Promise<TrendsState> {
    this.#running ??= this.#micro(trend, signal, progress).finally(() => {
      this.#running = undefined
    })
    return this.#running
  }

  async #micro(
    want: { kind: TrendSignal['kind']; text: string },
    signal: AbortSignal,
    progress: (p: number, msg?: string) => void,
  ): Promise<TrendsState> {
    const now = this.#now()
    const budget = this.#budget(now)
    const signals = this.#state.signals
    const trend = signals.find((s) => s.kind === want.kind && s.text === want.text) ?? {
      kind: want.kind,
      text: want.text,
      weight: 0.8,
      sources: [],
    }
    progress(0.1, `Writing for “${trend.text}”`)
    const base = this.#o.packs.base
    const baseManifests = base.manifests.filter((m) => m.id !== LIVE_PACK)
    const cat = buildCatalogue(baseManifests, base.index)
    const taken = this.#takenIds()
    const gen: Generated = {
      captionStyles: [],
      textPresets: [],
      templates: [],
      hashtags: [],
      errors: [],
    }
    let hooks: string[] = []
    const t0 = performance.now()
    const llm = this.#o.batchLlm ?? this.#o.llm
    if (await llm.available().catch(() => false)) {
      const r = await microGenerate({ llm, cat, signals, trend, taken, signal })
      gen.captionStyles.push(...r.captionStyles)
      gen.templates.push(...r.templates)
      gen.errors.push(...r.errors)
      hooks = r.hooks
      if (r.tokensPerSecond) gen.tokensPerSecond = r.tokensPerSecond
    }
    if (trend.kind === 'sound')
      gen.templates.push(
        ...remixTemplates(
          cat,
          [trend, ...signals.filter((s) => s.kind !== 'sound')],
          taken,
          1,
          now,
        ),
      )
    const llmMs = Math.round(performance.now() - t0)
    progress(0.5, 'Validating')
    if (gen.templates.length + gen.captionStyles.length > 0)
      await this.#publishFresh(gen, now, signal, true)
    if (trend.kind === 'topic') {
      const idea = hooks.length
        ? { ...fallbackIdea(trend.text, this.#templatePool(), signals), hooks: hooks.slice(0, 3) }
        : fallbackIdea(trend.text, this.#templatePool(), signals)
      this.#state.ideas = [
        ...this.#state.ideas.filter((i) => normalize(i.topic) !== normalize(trend.text)),
        idea,
      ].slice(-MAX_IDEAS)
    }
    this.#state.micro = {
      ...budget,
      count: budget.count + 1,
      sounds: (budget.sounds ?? 0) + (trend.kind === 'sound' ? 1 : 0),
      lastAt: now.toISOString(),
      done: Object.fromEntries(
        Object.entries({
          ...budget.done,
          [`${trend.kind}:${trend.text}`]: now.toISOString(),
        }).filter(([, at]) => now.getTime() - Date.parse(at) < MICRO_REPEAT_MS),
      ),
    }
    this.#state.ms = { ...this.#state.ms, microLlm: llmMs }
    if (gen.errors.length) this.#state.llm = { ...this.#state.llm, errors: gen.errors }
    await this.#save()
    this.#o.log.info(
      { trend: trend.text, items: gen.templates.length, ms: llmMs },
      'trend micro-run',
    )
    return this.#state
  }

  /* ------------------------------------------------------------------ full run */

  /** Runs a full refresh (single-flight; `force` refetches every source, e.g. manual). */
  refresh(
    signal: AbortSignal = new AbortController().signal,
    progress: (p: number, msg?: string) => void = () => {},
    force = true,
  ): Promise<TrendsState> {
    this.#running ??= this.#refresh(signal, progress, force).finally(() => {
      this.#running = undefined
    })
    return this.#running
  }

  #takenIds(): Set<string> {
    const previous = this.#o.packs.overlay.manifest
    return new Set<string>(
      previous
        ? (
            [
              'captionStyles',
              'textPresets',
              'templates',
              'filters',
              'animations',
              'effects',
            ] as const
          ).flatMap((c) => (previous[c] as Array<{ id: string }>).map((i) => i.id))
        : [],
    )
  }

  #templatePool(): Array<{ ref: string; item: TemplatePreset }> {
    const live = this.#o.packs.overlay.manifest
    return [
      ...(live?.templates ?? []).map((item) => ({ ref: `${LIVE_PACK}/${item.id}`, item })),
      ...this.#o.packs.base.manifests
        .filter((m) => m.id !== LIVE_PACK)
        .flatMap((m) => m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item }))),
    ]
  }

  /** Validates fresh items into the live pack, swaps it in and records item info. */
  async #publishFresh(
    gen: Pick<Generated, 'captionStyles' | 'textPresets' | 'templates'>,
    now: Date,
    signal: AbortSignal,
    micro = false,
  ): Promise<{ manifest: PackManifest; dir: string; ms: Record<string, number> }> {
    const base = this.#o.packs.base
    const baseManifests = base.manifests.filter((m) => m.id !== LIVE_PACK)
    const previous = this.#diskLive
    const iso = now.toISOString()
    const createdAt = new Map(this.#state.items.map((i) => [i.ref, i.createdAt]))
    const fresh: NewItems = {
      captionStyles: gen.captionStyles.map((g) => g.item),
      textPresets: gen.textPresets.map((g) => g.item),
      templates: gen.templates.map((g) => g.item),
    }
    const origins = new Map<string, Origin>(
      [...gen.captionStyles, ...gen.textPresets, ...gen.templates].map((g) => [
        `${LIVE_PACK}/${g.item.id}`,
        g.origin,
      ]),
    )
    for (const ref of origins.keys()) createdAt.set(ref, iso)
    const built = await buildLivePack({
      root: localPacksRoot(this.#o.dataRoot),
      base: { manifests: baseManifests, index: base.index, dir: base.dir },
      previous,
      previousDir: this.#o.packs.overlay.dir,
      createdAt,
      fresh,
      now,
      ffmpeg: this.#o.ffmpeg,
      log: this.#o.log,
      signal,
      ...(this.#o.skipThumbs ? { skipThumbs: true } : {}),
    })
    // Item info: carried items keep their origin/creation time; new ones get today's.
    const prevInfo = new Map(this.#state.items.map((i) => [i.ref, i]))
    const items: GeneratedItemInfo[] = []
    for (const c of ['templates', 'textPresets', 'captionStyles'] as const)
      for (const item of built.manifest[c]) {
        const ref = `${LIVE_PACK}/${item.id}`
        const origin = origins.get(ref)
        const prev = prevInfo.get(ref)
        if (origin && built.added.includes(ref))
          items.push({
            ref,
            collection: c,
            name: item.name,
            trend: origin.trend,
            kind: origin.kind,
            createdAt: iso,
            ...(micro ? { micro: true } : {}),
          })
        else if (prev) items.push(prev)
      }
    this.#diskLive = built.manifest
    this.#o.packs.setOverlay({
      manifest: this.#viewOfLive(this.#state.signals.filter((s) => !s.decaying)),
      dir: built.dir,
      scores: new Map(this.#state.scores),
    })
    this.#state = { ...this.#state, items, dropped: built.dropped }
    return { manifest: built.manifest, dir: built.dir, ms: built.ms }
  }

  async #refresh(
    signal: AbortSignal,
    progress: (p: number, msg?: string) => void,
    force: boolean,
  ): Promise<TrendsState> {
    const t0 = performance.now()
    const now = this.#now()
    const ms: Record<string, number> = {}
    const lap = (key: string, since: number): number => {
      ms[key] = Math.round(performance.now() - since)
      return performance.now()
    }
    // A new state object per run: callers may still hold the previous run's result.
    this.#state = { ...this.#state, lastAttemptAt: now.toISOString() }
    const llm = this.#o.batchLlm ?? this.#o.llm
    try {
      progress(0.02, 'Reading trend sources')
      let t = performance.now()
      // The model loads while the sources download (they take longer than the load).
      const llmOkP = llm.available().catch(() => false)
      void llmOkP.then((ok) => {
        if (ok && !signal.aborted)
          llm.warm?.(signal).catch((err: unknown) => {
            if (!signal.aborted) this.#o.log.warn({ err }, 'trend LLM warm-up failed')
          })
      })
      await this.fetchDue(signal, force)
      const active = new Set(this.#sources.filter((s) => this.sourceOn(s)).map((s) => s.id))
      const anyData = this.#snapshots()
        .latestBatches()
        .some((b) => active.has(b.source) && b.items.length > 0 && this.#answered(b, now.getTime()))
      if (!anyData && this.#state.sources.some((s) => s.state === 'error'))
        throw new Error('no trend source could be reached')
      t = lap('sources', t)

      progress(0.15, 'Ranking packs')
      let signals = await this.rerank(signal)
      const llmOk = await llmOkP
      if (llmOk) {
        // The model's second opinion on the top topics and hashtags: news the keyword
        // rules missed (a bare name trending because someone died) leaves the feed and the
        // ideas below. Cached, so the 10-minute re-ranks apply it without the model.
        progress(0.2, 'Screening out news')
        const screen = await screenSignals({
          llm,
          signals: signals.slice(0, 120),
          cache: this.#state.screened,
          now,
          signal,
        })
        this.#state = { ...this.#state, screened: screen.cache }
        if (screen.error) this.#o.log.warn({ err: screen.error }, 'trend news screen failed')
        if (screen.rejected > 0) signals = await this.rerank(signal)
        else await this.#save()
      }
      t = lap('rank', t)

      const base = this.#o.packs.base
      const baseManifests = base.manifests.filter((m) => m.id !== LIVE_PACK)
      const cat = buildCatalogue(baseManifests, base.index)
      const taken = this.#takenIds()
      const remixed = remixTemplates(cat, signals, taken, 3, now)
      progress(0.3, 'Writing new presets')
      let llmUsed = false
      let gen = undefined as Awaited<ReturnType<typeof llmGenerate>> | undefined
      // Presets first (the templates wait for the new hook and caption refs), then the ideas
      // for the top topics (others are written when their card opens): they only need the
      // templates that exist already. All of it is asked together, so a multi-slot runtime
      // decodes it at once and the presets reach the queue ahead of the ideas.
      const genP = llmOk ? llmGenerate({ llm, cat, signals, taken, signal }) : undefined
      const topics = this.#prefetchTopics(signals, now)
      const ideasP = reelIdeas({
        llm: llmOk ? llm : undefined,
        topics,
        templates: this.#templatePool(),
        signals,
        signal,
      })
      // Awaited below; this only keeps an abort during generation from going unhandled.
      ideasP.catch(() => undefined)
      if (genP) {
        gen = await genP
        llmUsed = gen.captionStyles.length + gen.textPresets.length + gen.templates.length > 0
      }
      t = lap('generate', t)

      progress(0.6, 'Validating and rendering thumbnails')
      const built = await this.#publishFresh(
        {
          captionStyles: gen?.captionStyles ?? [],
          textPresets: gen?.textPresets ?? [],
          // Generated templates first: they are the reason this pack exists.
          templates: [...(gen?.templates ?? []), ...remixed],
        },
        now,
        signal,
      )
      ms.validate = built.ms.validate ?? 0
      ms.thumbs = built.ms.thumbs ?? 0
      t = lap('pack', t)

      progress(0.85, 'Writing reel ideas')
      const ideas = await ideasP
      t = lap('ideas', t)

      const llmHashtags = gen?.hashtags ?? this.#state.llmHashtags ?? []
      const llmErrors = [...(gen?.errors ?? []), ...(ideas.error ? [`ideas: ${ideas.error}`] : [])]
      const keep = new Set(topics.map(normalize))
      this.#state = {
        ...this.#state,
        generatedAt: now.toISOString(),
        llmHashtags,
        hashtags: [
          ...new Set([...llmHashtags, ...topOf(signals, 'hashtag', 20).map((s) => s.text)]),
        ].slice(0, 30),
        ideas: [
          // Template-based ideas from runs without the model go once it writes again (their
          // cards are rewritten by it when opened). Ideas stored before the `ai` flag (unknown)
          // stay until they age out.
          ...this.#state.ideas.filter(
            (i) => !keep.has(normalize(i.topic)) && (i.ai !== false || !ideas.usedLlm),
          ),
          ...ideas.ideas,
        ].slice(-MAX_IDEAS),
        llm: {
          used: llmUsed || ideas.usedLlm,
          ...(gen?.tokensPerSecond ? { tokensPerSecond: gen.tokensPerSecond } : {}),
          ...(llmErrors.length ? { errors: llmErrors } : {}),
        },
        ms: { ...ms, total: Math.round(performance.now() - t0) },
      }
      delete this.#state.lastError
      await this.#save()

      if (this.settings().autoPublish && this.#o.config.publish === 'github') {
        progress(0.95, 'Publishing')
        await this.#publish(built.manifest, built.dir)
      }
      this.#o.log.info(
        { ms: this.#state.ms, items: this.#state.items.length, llm: llmUsed },
        'trends refreshed',
      )
      return this.#state
    } catch (err) {
      if (!signal.aborted) {
        this.#state.lastError = (err as Error).message
        await this.#save().catch(() => undefined)
      }
      throw err
    }
  }

  async #publish(manifest: PackManifest, dir: string): Promise<void> {
    const at = this.#now().toISOString()
    try {
      const repo = this.#o.config.publishRepo
      if (!repo) throw new Error('set PUBLISH_TRENDS_REPO (owner/name)')
      const res: PublishResult = await publishLivePack({
        repo,
        mode: this.#o.config.publishMode,
        manifest,
        dir,
        ...(this.#o.exec ? { exec: this.#o.exec } : {}),
      })
      this.#state.publish =
        res.status === 'published'
          ? { at, status: `published (${res.mode})`, ...(res.prUrl ? { url: res.prUrl } : {}) }
          : { at, status: 'skipped', error: res.reason }
    } catch (err) {
      this.#o.log.warn({ err }, 'trend pack publish failed')
      this.#state.publish = { at, status: 'failed', error: (err as Error).message }
    }
    await this.#save()
  }

  /* ------------------------------------------------------------------ on-demand ideas */

  // The social overlay is rebuilt on refresh or restart. Keep cached copy, but
  // bind the card to the current edit for this exact topic when one is available.
  #currentIdea(idea: ReelIdea): ReelIdea {
    const item = this.#social.find((t) => matchesSocialTopic(t, idea.topic))
    return item ? { ...idea, template: LIVE_PACK + '/' + item.id } : idea
  }

  /** A reel idea for any topic (cached; LLM when available, else template-based). */
  async ideaFor(topic: string, signal: AbortSignal): Promise<ReelIdea> {
    const key = normalize(topic)
    const cached = this.#state.ideas.find((i) => normalize(i.topic) === key)
    const llmOk = await this.#o.llm.available().catch(() => false)
    // A template-based idea is rewritten by the model once it can (written while it was off).
    // One stored before the `ai` flag may be the model's: it is kept, never silently redone.
    if (cached && (cached.ai !== false || !llmOk)) return this.#currentIdea(cached)
    const snap = this.#o.packs.snapshot
    const templates = snap.manifests
      .flatMap((m) => m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })))
      .sort(
        (a, b) =>
          Number(b.ref.startsWith(`${LIVE_PACK}/`)) - Number(a.ref.startsWith(`${LIVE_PACK}/`)),
      )
    const { ideas } = await reelIdeas({
      llm: llmOk ? this.#o.llm : undefined,
      topics: [key],
      templates,
      signals: this.#state.signals,
      signal,
    })
    const idea = ideas[0]!
    this.#state.ideas = [
      ...this.#state.ideas.filter((i) => normalize(i.topic) !== key),
      idea,
    ].slice(-MAX_IDEAS)
    await this.#save()
    return idea
  }

  /* ------------------------------------------------------------------ feedback */

  /**
   * The owner's view of the feed: niches from Settings, niche affinity learnt from thumbs
   * up/down and the topics hidden with thumbs-down. `factor` is a topic's personal ranking factor.
   */
  #personal(now: Date) {
    const votes = this.#state.feedback ?? []
    const mine = new Set(this.settings().niches)
    const affinity = nicheAffinity(votes, now)
    const hidden = hiddenTopics(votes)
    const factor = (niches: readonly Niche[] | undefined): number =>
      (niches?.some((n) => mine.has(n)) ? NICHE_BOOST : 1) *
      affinityFactor(affinityOf(niches, affinity))
    return {
      votes,
      mine,
      affinity,
      hidden,
      factor,
      /** Whether the boost changes anything (no niches, no votes → plain ranking). */
      active: mine.size > 0 || Object.keys(affinity).length > 0,
      forYou: (niches: readonly Niche[] | undefined): boolean =>
        niches?.some((n) => mine.has(n)) === true ||
        affinityOf(niches, affinity) >= FOR_YOU_AFFINITY,
    }
  }

  /**
   * Topics the daily run writes ideas for: the shown top topics minus hidden ones, in the
   * "For you" order (so liked niches get their ideas ready first).
   */
  #prefetchTopics(signals: readonly TrendSignal[], now: Date): string[] {
    const p = this.#personal(now)
    return topOf(signals, 'topic', TOPICS_SHOWN + p.hidden.size)
      .filter((s) => !p.hidden.has(normalize(s.text)))
      .slice(0, TOPICS_SHOWN)
      .map((s) => ({ s, w: s.weight * p.factor(s.niches) }))
      .toSorted((a, b) => b.w - a.w)
      .slice(0, PREFETCH_IDEAS)
      .map((x) => x.s.text)
  }

  /** Votes and learnt niche affinity, as the summary sends them. */
  feedback(now = this.#now()): TrendsFeedback {
    const p = this.#personal(now)
    return {
      votes: p.votes.map(({ topic, vote, at }) => ({ topic, vote, at })),
      affinity: p.affinity,
    }
  }

  /**
   * Thumbs up/down (or 'clear') on a topic or its idea. A thumbs-down hides the topic and its
   * idea until cleared and lowers its niches a little; a thumbs-up raises them. Persisted
   * with the trend state.
   */
  async vote(topic: string, vote: Vote | 'clear'): Promise<TrendsFeedback> {
    const key = normalize(topic)
    if (!key) throw new Error('empty topic')
    const now = this.#now()
    const s = this.#state
    const sig = [...s.signals, ...Object.values(s.byRegion ?? {}).flat()].find(
      (x) => x.kind !== 'sound' && normalize(x.text) === key,
    )
    const niches = sig?.niches ?? nichesOf(key)
    this.#state = {
      ...this.#state,
      feedback: castVote(this.#state.feedback ?? [], { topic: key, vote, niches, now }),
    }
    await this.#save()
    return this.feedback(now)
  }

  /** Whether synced trending-sound previews are enabled on this host (opt-in). */
  get soundPreview(): boolean {
    return this.#o.config.soundPreview === true
  }

  /** The top sounds, what reels use first. */
  #sounds(signals: readonly LiveSignal[], n: number) {
    return reelFirst(signals.filter((x) => x.kind === 'sound'))
      .slice(0, n)
      .flatMap((x) => soundsOf([x], 1))
  }

  /** Today's trending sounds as profiles for trend-matched music (best first). */
  soundProfiles(n = 8): TrendSoundProfile[] {
    // Keep names in Trending. Only songs with musical evidence take up a matching slot.
    return this.#sounds(this.#state.signals, this.#state.signals.length)
      .filter(feelKnown)
      .slice(0, n)
      .map(soundProfile)
  }

  /** Source credits to show next to the data (some sources' terms require them). */
  credits(): Array<{ label: string; url: string }> {
    const used = new Set(this.#state.sources.filter((s) => s.state === 'ok').map((s) => s.id))
    const out = this.#sources.filter((s) => s.credit && used.has(s.id)).map((s) => s.credit!)
    if (this.#o.config.getsongbpmKey) out.push(GETSONGBPM_CREDIT)
    return out
  }

  /**
   * Summary for `GET /api/trends`: `region` picks a scope (default: the blend of all
   * regions), `niche` narrows topics and hashtags to one niche. Without a niche filter, topics
   * in the owner's niches (Settings) and in niches they liked (thumbs-up) are boosted ("For you");
   * topics hidden with thumbs-down and their ideas are left out.
   */
  summary(opts: { region?: string | undefined; niche?: string | undefined } = {}): TrendsSummary {
    const s = this.#state
    const now = this.#now()
    const settings = this.settings()
    const fresh = (iso: string) => now.getTime() - Date.parse(iso) < 36 * HOUR
    const region = opts.region?.toUpperCase()
    const scope = region && s.byRegion?.[region] ? region : 'ALL'
    const me = this.#personal(now)
    const votes = new Map(me.votes.map((v) => [v.topic, v.vote]))
    const pool: LiveSignal[] = (scope === 'ALL' ? s.signals : s.byRegion![scope]!).filter(
      (x) => x.kind === 'sound' || !me.hidden.has(normalize(x.text)),
    )
    const niche = (NICHES as readonly string[]).includes(opts.niche ?? '')
      ? (opts.niche as Niche)
      : undefined
    const ranked = (kind: TrendSignal['kind']) => {
      let list = pool.filter((x) => x.kind === kind)
      if (niche) list = list.filter((x) => x.niches?.includes(niche))
      else if (me.active && (kind === 'topic' || kind === 'hashtag'))
        list = list
          .map((x) => {
            const f = me.factor(x.niches)
            return f === 1 ? x : { ...x, weight: x.weight * f }
          })
          .sort((a, b) => b.weight - a.weight)
      return list
    }
    const wire = (x: LiveSignal): TrendSignalSummary => ({
      text: x.text,
      weight: Math.round(Math.min(1, x.weight) * 1000) / 1000,
      sources: x.sources,
      lifecycle: x.lifecycle ?? 'steady',
      velocity: x.velocity ?? 0,
      ...(x.rankDelta !== undefined ? { rankDelta: x.rankDelta } : {}),
      ...(x.growth !== undefined ? { growth: x.growth } : {}),
      niches: x.niches ?? [],
      ...(x.platforms?.length ? { platforms: x.platforms } : {}),
      ...(x.firstSeen ? { firstSeen: x.firstSeen } : {}),
      ...(me.forYou(x.niches) ? { forYou: true } : {}),
      ...(votes.has(normalize(x.text)) ? { vote: votes.get(normalize(x.text))! } : {}),
    })
    const live = this.#o.packs.overlay.manifest
    const liveIds = new Set(
      live
        ? [...live.templates, ...live.textPresets, ...live.captionStyles].map(
            (i) => `${LIVE_PACK}/${i.id}`,
          )
        : [],
    )
    const soundSignals = withPlatforms(reelFirst(pool.filter((x) => x.kind === 'sound')), SOUNDS)
    const nicheHashtags = niche ? new Set(ranked('hashtag').map((x) => x.text)) : undefined
    // Preserve the idea cache for direct lookups. Only publish ideas that still have a
    // supporting signal in this region and niche, including after a source is disabled.
    const activeIdeas = new Set(
      [...ranked('topic'), ...ranked('format')].map((x) => normalize(x.text)),
    )
    return {
      enabled: this.#o.config.enabled,
      generatedAt: s.generatedAt ?? null,
      lastAttemptAt: s.lastAttemptAt ?? null,
      lastError: s.lastError ?? null,
      rerankedAt: s.rerankedAt ?? null,
      stale: this.stale(now),
      running:
        this.running ||
        (this.#activeJobId !== undefined && this.#queue?.active(this.#activeJobId) !== undefined),
      nextRunAt: this.#o.config.enabled ? this.nextRunAt(now) : null,
      region: scope,
      regions: [
        { code: 'ALL', weight: 1 },
        ...this.regions.map((r) => ({ code: r.code, weight: r.weight })),
      ],
      niche: niche ?? null,
      niches: [...NICHES],
      sources: s.sources,
      credits: this.credits(),
      topics: withPlatforms(ranked('topic'), TOPICS_SHOWN).map(wire),
      rising: pool
        .filter(
          (x) =>
            x.lifecycle === 'rising' &&
            (x.kind === 'topic' || x.kind === 'sound' || x.kind === 'format') &&
            (!niche || x.niches?.includes(niche)),
        )
        .slice(0, 8)
        .map((x) => ({ kind: x.kind, ...wire(x) })),
      hashtags: (nicheHashtags ? s.hashtags.filter((h) => nicheHashtags.has(h)) : s.hashtags).slice(
        0,
        24,
      ),
      recipes: (s.recipes ?? []).filter((r) => recipeHeat(r, now.getTime()) > 0),
      formats: ranked('format').slice(0, 10).map(wire),
      aesthetics: ranked('aesthetic').slice(0, 10).map(wire),
      sounds: this.#sounds(soundSignals, SOUNDS).map((x) => {
        const sig = soundSignals.find((y) => normalize(y.text) === normalize(x.title))
        return {
          ...x,
          ...(feelKnown(x) ? soundFeel(x) : {}),
          ...(sig?.firstSeen ? { firstSeen: sig.firstSeen } : {}),
          fresh: sig?.firstSeen ? fresh(sig.firstSeen) : false,
          sources: sig?.sources ?? [],
          ...(sig?.platforms?.length ? { platforms: sig.platforms } : {}),
          lifecycle: sig?.lifecycle ?? 'steady',
          velocity: sig?.velocity ?? 0,
          ...(sig?.growth !== undefined ? { growth: sig.growth } : {}),
          ...(sig?.climb !== undefined ? { climb: sig.climb } : {}),
          link:
            sig?.meta?.link ??
            `https://www.deezer.com/search/${encodeURIComponent(`${x.title} ${x.artist ?? ''}`.trim())}`,
        }
      }),
      items: s.items
        .filter((i) => liveIds.has(i.ref))
        .map((i) => ({ ...i, fresh: fresh(i.createdAt) })),
      ideas: s.ideas
        .filter((i) => activeIdeas.has(normalize(i.topic)))
        .map((i) => this.#currentIdea(i)),
      feedback: this.feedback(now),
      llm: s.llm,
      llmBudget: {
        microToday: this.#budget(now).count,
        microMax: MICRO_PER_DAY,
      },
      filteredCount: s.filtered?.length ?? 0,
      settings,
      publishAvailable: this.#o.config.publish === 'github',
      soundPreview: this.soundPreview,
      publish: s.publish ?? null,
      ms: s.ms ?? null,
    }
  }
}

/** Keeps the first `n` signals of each kind. */
const perKind = <T extends TrendSignal>(signals: readonly T[], n: number): T[] => {
  const counts = new Map<string, number>()
  return signals.filter((s) => {
    const c = (counts.get(s.kind) ?? 0) + 1
    counts.set(s.kind, c)
    return c <= n
  })
}

export interface TrendSignalSummary {
  text: string
  weight: number
  sources: string[]
  lifecycle: Lifecycle
  /** -1..1 (positive = climbing). */
  velocity: number
  /** Places gained in ~24 h. */
  rankDelta?: number
  /** Source-reported growth per day (0.12 = +12 %). */
  growth?: number
  niches: Niche[]
  /** Social platforms whose sources report it ("Trending on TikTok"). */
  platforms?: Platform[]
  firstSeen?: string
  /** In one of the owner's niches, or in a niche they liked (thumbs-up). */
  forYou?: boolean
  /** The owner's vote on it (thumbs-down topics are hidden, so in practice 'up'). */
  vote?: Vote
}

/** The owner's votes (newest last) and the niche affinity learnt from them, in (-1, 1). */
export interface TrendsFeedback {
  votes: Array<{ topic: string; vote: Vote; at: string }>
  affinity: Partial<Record<Niche, number>>
}

export interface TrendsSummary {
  enabled: boolean
  generatedAt: string | null
  lastAttemptAt: string | null
  lastError: string | null
  rerankedAt: string | null
  stale: boolean
  running: boolean
  nextRunAt: string | null
  /** Scope shown: 'ALL' (blend) or a region code. */
  region: string
  regions: Array<{ code: string; weight: number }>
  niche: Niche | null
  niches: Niche[]
  sources: SourceStatus[]
  credits: Array<{ label: string; url: string }>
  topics: TrendSignalSummary[]
  /** Items that turned Rising (topics, sounds, formats), best first. */
  rising: Array<TrendSignalSummary & { kind: TrendSignal['kind'] }>
  hashtags: string[]
  /** Formats going round that can be cut from one's own pictures. */
  recipes: TrendRecipe[]
  formats: TrendSignalSummary[]
  aesthetics: TrendSignalSummary[]
  sounds: Array<{
    title: string
    artist?: string | undefined
    bpm: number
    measured: boolean
    weight: number
    genre?: string | undefined
    key?: string | undefined
    tags?: string[] | undefined
    /** Absent when nothing is known about how the song sounds. */
    mood?: MusicMood
    energy?: number
    /** First seen on a chart (ISO) and whether that was within 36 h. */
    firstSeen?: string
    fresh: boolean
    sources: string[]
    platforms?: Platform[]
    lifecycle: Lifecycle
    velocity: number
    growth?: number
    climb?: number
    /** The real song (Spotify/Apple/YouTube/Last.fm page, else a Deezer search). */
    link: string
  }>
  items: Array<GeneratedItemInfo & { fresh: boolean }>
  ideas: ReelIdea[]
  feedback: TrendsFeedback
  llm: TrendsState['llm']
  llmBudget: { microToday: number; microMax: number }
  filteredCount: number
  settings: Required<TrendsSettings>
  publishAvailable: boolean
  /** Synced previews of trending sounds are enabled (TRENDS_SOUND_PREVIEW=1). */
  soundPreview: boolean
  publish: TrendsState['publish'] | null
  ms: Record<string, number> | null
}

export type TrendsJobPayload =
  { mode?: 'full' } | { mode: 'micro'; kind: TrendSignal['kind']; text: string }

/** The `trends` job: a full run or one micro-run, low priority, in the AI resource class. */
export const trendsJob = (service: () => TrendsService | undefined): JobDefinition => ({
  kind: 'trends',
  resource: 'ai',
  defaultPriority: 200,
  // Local-LLM work: yield to the user's AI jobs, finish when it is quiet.
  preemptible: true,
  yieldDuringMedia: true,
  handler: async (ctx) => {
    const s = service()
    if (!s) throw new Error('trend engine is not running')
    const p = (ctx.payload ?? {}) as TrendsJobPayload
    if (p.mode === 'micro') {
      const state = await s.micro(p, ctx.signal, (x, m) => ctx.progress(x, m))
      return { micro: p.text, items: state.items.length, ms: state.ms }
    }
    const state = await s.refresh(ctx.signal, (x, m) => ctx.progress(x, m))
    return { generatedAt: state.generatedAt, items: state.items.length, ms: state.ms }
  },
})
