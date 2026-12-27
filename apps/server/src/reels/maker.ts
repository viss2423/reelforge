/**
 * Makes reels by itself, from "these clips, like this" to one that can be watched: the phone
 * only has to stay until its files are sent.
 *
 *   waiting   for clips that are still being sent; each has its place in the order picked,
 *             and goes into the reel at that place as soon as it can be read
 *   working   job `autoedit`: the clips are looked at, the app's own Auto edit runs here
 *             (web src/headless.ts), then everything the reel plays is waited for
 *   ready     edited, and nothing of it is being prepared any more
 *
 * What is known about a reel is one record in the database, written together with the project
 * it belongs to, so a restart goes on where it was and nothing is done twice. The edit is
 * saved like any device's: on the newest revision, in one step, and not at all when the
 * creator has reworked the reel in the meantime.
 */
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import {
  canCutOut,
  cutId,
  insertAudioClip,
  insertMediaClip,
  insertMusicClip,
  notArrivedNote,
  unreadableNote,
  mainTrack,
  newId,
  spokenLanguage,
  PAPER_WAIT_MS,
  tornId,
  wantsHandmade,
  type Asset,
  type AssetKind,
  type Job,
  type JobKind,
  type Project,
  type ReelStatus,
  type ServerEvent,
} from '@reelforge/core'
import type { FastifyInstance } from 'fastify'
import type {
  AutoEditDeps,
  AutoEditOptions,
  AutoEditResult,
  MusicPort,
  Request,
} from '../../../web/src/headless.ts'
import { cutsAnything } from '../ai/matte/models.ts'
import { llmStatus } from '../ai/llm/index.ts'
import type {
  DataPaths,
  JobContext,
  JobDefinition,
  ResourceClass,
  Toolchain,
} from '../contracts.ts'
import type { SqliteStore, UploadPlace } from '../db/store.ts'
import type { EventBus } from '../jobs/events.ts'
import { DEFAULT_CONCURRENCY, type JobQueue } from '../jobs/queue.ts'
import { findParakeet } from '../ai/transcribe/parakeet.ts'
import { CUT_AHEAD, looksCloser } from '../media/jobs.ts'
import { CUTS_WAIT_MS, ENOUGH_CUT, papersFor } from '../media/paper/all.ts'
import { piecesOf, sheets } from '../media/paper/index.ts'
import { frameFile, soonPaper } from '../media/photo.ts'
import type { AppLogger } from '../logger.ts'
import { musicServiceFor } from '../music/index.ts'
import type { PacksService } from '../packs/service.ts'
import { Countdown, Timings } from './eta.ts'
import { reelIdeas } from './ideas.ts'
import { sampleFilmstrips } from './filmstrips.ts'

type Headless = typeof import('../../../web/src/headless.ts')

/** Requests the host makes to its own routes carry this, with a secret of this process. */
export const HOST_HEADER = 'x-reelforge-host'
/** Who saved a revision, when it was the host. */
export const HOST_ORIGIN = 'host'

/** What the phone asks for; the edit's own options are checked by the edit. */
export interface MakeOptions extends Partial<AutoEditOptions> {
  target: number
  vibe: string
  by?: 'ai' | 'pro'
}

export interface MakeClip {
  /** Already in the library; otherwise it is about to be sent. */
  assetId?: string
  soundtrack?: { length: number; start: 'start' | 'drop' }
}

interface Slot extends MakeClip {
  clipId?: string
  /**
   * Cannot be read, or the creator goes on without it. `late`: the host did, since nothing came
   * any more; it goes in when it comes after all.
   */
  out?: 'unreadable' | 'dropped' | 'late'
  /** Came when the reel was made already; until it is ready with it. */
  late?: boolean
}

interface Run {
  projectId: string
  run: string
  state: ReelStatus['state'] | 'cancelled'
  since: string
  options: MakeOptions
  slots: Slot[]
  jobId?: string
  /** The edit is in the project: what is left is waiting for the rest. */
  edited?: boolean
  revision?: number
  error?: string
  /** Its creator has been told that the rest is still on the phone. */
  reminded?: boolean
  /** Made once more for a clip that came by itself: they know that it is ready. */
  known?: boolean
  /**
   * Made once more with late clips. The reel as it is stays in the project until then, to look
   * at and to save; the clips are laid out in the outcome's `before`.
   */
  adding?: boolean
}

/** The edit as the app goes on with it: undo, another version, another song. */
export interface ReelOutcome {
  revision: number
  options: MakeOptions
  before: Project
  /** Without the assets, which every device has. */
  result?: unknown
}

export interface MakerDeps {
  store: SqliteStore
  queue: () => JobQueue
  bus: EventBus
  paths: DataPaths
  tools: Toolchain
  packs: PacksService
  log: AppLogger
  /** The edit's code (tests). */
  load?: () => Promise<Headless>
  /** The language model writes titles here (tests). */
  llm?: () => boolean
  /** Gets ready what photos need, while they are still being sent. */
  warm?: () => Promise<void>
  /** Lets go of that when no more photos are cut out: it holds gigabytes. */
  cool?: () => void
  /** Longest wait for what an edit is better with, and for what the reel cannot do without. */
  waits?: {
    cutOuts?: number
    all?: number
    clips?: number
    song?: number
    paper?: number
  }
}

/** Where the songs of the last reels are kept: the next one gets another. */
const MEMORY_KEY = 'reels.memory'
const TICK_MS = 1000
const REMIND_TICKS = 10
/** Asked of the creator: the photos are read, but not every one of them has to be cut out. */
const CUT_OUTS_WAIT_MS = 60_000
/** So many photos cut out are what most ideas can use. */
const ENOUGH_AHEAD = 2
/** The edit asks for its best moments this soon after it began. */
const MOMENTS_MS = 2_000
const ALL_WAIT_MS = 30 * 60_000
const WARM_FROM_MS = 1_000
const SONG_TRIES = 3
const SONG_AGAIN_MS = 3_000
/** As the edit says it (headless.ts is only loaded when it is needed). */
const SONG_LABEL = 'Getting the song'
/** The edit does nothing else meanwhile: what it takes itself is measured without that. */
const PAPER_LABEL = 'Cutting out your photos'
const WAITS: ReadonlySet<string> = new Set([SONG_LABEL, PAPER_LABEL])
/** After these a photo has what its pieces of paper are made of. */
const PAPER_AFTER: ReadonlySet<JobKind> = new Set(['thumbnails', 'head', 'matte'])
/** The edit asks for paper from this many photos on. */
const PAPER_FROM = 3
/** The time left goes up once when the look turns out to be one of paper: never from less. */
const OPEN_LEAST_S = 6
/** So many photos looked at say how many of the others are worth cutting out. */
const SEEN = 3
/** Nothing has come from the phone for this long: the app was closed too early. */
const CLIPS_WAIT_MS = 60_000
/** With more than this share missing it would be another reel: that is for its creator to say. */
const MAY_LACK = 1 / 4

/** What looks at a clip before the edit. */
const LOOKS: ReadonlySet<JobKind> = new Set(['probe', 'thumbnails', 'head'])
const CUTS: ReadonlySet<JobKind> = new Set(['matte'])
/** What the reel needs to play and look right. */
const NEEDS: ReadonlySet<JobKind> = new Set([
  'probe',
  'thumbnails',
  'head',
  'matte',
  'proxy',
  'waveform',
  'beats',
  'denoise',
])
/** What the time left is made of. */
const COUNTED: ReadonlySet<JobKind> = new Set([...NEEDS, 'scenes', 'transcribe'])
const CLASS: Partial<Record<JobKind, ResourceClass>> = {
  probe: 'io',
  proxy: 'gpu-proxy',
  matte: 'ai',
  transcribe: 'ai',
}

/** What a job's time is remembered as: songs are not videos. */
const timed = (kind: JobKind, a: Asset | undefined): string =>
  ((kind === 'proxy' || kind === 'thumbnails') && a && a.kind !== 'image') ||
  (kind === 'probe' && a?.kind === 'audio')
    ? `${kind}:${a.kind}`
    : kind
/** Seconds of it; of 1080p at 30 frames where every picture is read as it was filmed. */
const sizeFor = (kind: JobKind, a: Asset | undefined): number => {
  if (!a || a.kind === 'image') return 0
  const s = (a.duration ?? 0) / 1_000_000
  if (a.kind !== 'video' || (kind !== 'proxy' && kind !== 'thumbnails')) return s
  const { width = 1080, height = 1920, fps = 30 } = a
  return s * Math.max(0.25, (width * height * fps) / (1080 * 1920 * 30))
}

const base = (outcome: ReelOutcome, now: Project): Project => ({
  ...outcome.before,
  name: now.name,
  revision: now.revision,
})

const isFinal = (j: Job): boolean =>
  j.status === 'done' || j.status === 'failed' || j.status === 'cancelled'

/** Pixel samples are bytes, which JSON has no word for. */
const packed = (_: string, v: unknown): unknown =>
  v instanceof Uint8Array ? { $bytes: Buffer.from(v).toString('base64') } : v

export const assetsOf = (p: Project): Set<string> =>
  new Set(
    p.tracks.flatMap((t) =>
      t.clips.flatMap((c) => ('assetId' in c && c.assetId ? [c.assetId] : [])),
    ),
  )

/** The photos and videos of which only the subject is seen somewhere, or would be with a cut-out. */
const seenCutOut = (p: Project): Set<string> => {
  const clips = p.tracks.flatMap((t) => t.clips)
  // Words behind somebody: whoever is separated on the main track stands in front of them.
  const all = clips.some((c) => c.type === 'text' && c.behindSubject)
  return new Set([
    ...clips.flatMap((c) =>
      'background' in c && c.background && c.background.mode !== 'keep' ? [c.assetId] : [],
    ),
    ...(all ? mainTrack(p).clips.flatMap((c) => ('assetId' in c ? (c.assetId ?? []) : [])) : []),
  ])
}

/** What the photos show is not known yet: done sooner than told pleases, later does not. */
const UNSURE = 1.15

type Beside = 'song' | 'paper'

interface Live {
  phase: 'look' | 'edit' | 'finish'
  message: string
  editing?: number
  /** What the edit may have to wait for: a song found and made ready, photos made into paper. */
  beside: Partial<Record<Beside, { from: number; to?: number; size: number }>>
  /** Ends the making of paper. */
  paper: AbortController
  /** The clearest photos were not cut out first: a handmade edit then waits so much longer. */
  owed: number
  song?: string
  /** The edit only waits for one of those. */
  waiting: boolean
  countdown: Countdown
  told: { eta: number; late: boolean; progress: number }
}

/** An edit that follows something else has no look of its own. */
const maybePaper = ({ options: { by, templateRef, reference } }: Run): boolean =>
  by !== 'pro' && !templateRef && !reference

export class ReelMaker {
  readonly #d: MakerDeps
  readonly timings: Timings
  /** Lets the host's own requests through the door. */
  readonly token = randomBytes(32).toString('hex')
  /** Videos whose cuts were asked for: once, even when they cannot be found. */
  readonly #scanned = new Set<string>()
  readonly #heard = new Set<string>()
  readonly #live = new Map<string, Live>()
  /** Ends the paper of reels whose files are still being sent. */
  readonly #early = new Map<string, AbortController>()
  readonly #said = new Map<string, string>()
  readonly #listeners = new Set<(s: ReelStatus) => void>()
  #app: ((app: FastifyInstance) => void) | undefined
  readonly #ready = new Promise<FastifyInstance>((resolve) => {
    this.#app = resolve
  })
  #headless: Promise<Headless> | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  #off: (() => void) | undefined
  #stopping = false
  #ticks = 0
  /** Since when the model for cut-outs is being loaded. */
  #warming: number | undefined
  /** Since when the model for the cut-outs is there. */
  #warm = 0

  constructor(d: MakerDeps) {
    this.#d = d
    this.timings = new Timings(d.store.db)
  }

  /* ------------------------------------------------------------ the record */

  #get(projectId: string): Run | undefined {
    const row = this.#d.store.db
      .prepare('SELECT data FROM reel_runs WHERE project_id = ?')
      .get(projectId) as { data: string } | undefined
    return row && (JSON.parse(row.data) as Run)
  }

  #all(open = false): Run[] {
    const only = open ? ` WHERE data ->> '$.state' NOT IN ('ready', 'failed')` : ''
    const rows = this.#d.store.db.prepare('SELECT data FROM reel_runs' + only).all() as {
      data: string
    }[]
    return rows.map((r) => JSON.parse(r.data) as Run)
  }

  #put(run: Run): void {
    this.#d.store.db
      .prepare(
        `INSERT INTO reel_runs (project_id, updated_at, data) VALUES (?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET updated_at = excluded.updated_at, data = excluded.data`,
      )
      .run(run.projectId, new Date().toISOString(), JSON.stringify(run))
  }

  #enter(run: Run, state: Run['state']): void {
    if (run.state !== state) run.since = new Date().toISOString()
    run.state = state
    this.#put(run)
    if (state !== 'working') {
      this.#live.get(run.projectId)?.paper.abort()
      this.#live.delete(run.projectId)
    }
    if (state !== 'working' && state !== 'waiting') {
      this.#early.get(run.projectId)?.abort()
      this.#early.delete(run.projectId)
      for (const { assetId } of run.slots)
        if (assetId && soonPaper.delete(assetId))
          void rm(frameFile(this.#d.paths, assetId, 'paper'), { force: true })
    }
    this.#say(run)
  }

  /** What the phone gets to know. A reel nobody is making has none. */
  #status(run: Run): ReelStatus | undefined {
    if (run.state === 'cancelled') return undefined
    const live = this.#live.get(run.projectId)
    const working = run.state === 'working'
    const missing = run.slots.flatMap((s, i) =>
      s.assetId || (s.out && s.out !== 'late') ? [] : [i],
    )
    const lost = run.slots.filter((s) => s.out === 'unreadable').length
    return {
      projectId: run.projectId,
      run: run.run,
      state: run.state,
      message:
        run.state === 'waiting'
          ? 'Adding your clips'
          : working
            ? run.slots.some((s) => s.late)
              ? this.#addingNote(run)
              : (live?.message ?? 'Looking at your clips')
            : run.state === 'ready'
              ? [notArrivedNote(missing.length), unreadableNote(lost)]
                  .filter(Boolean)
                  .join(' · ') || 'Ready'
              : 'Not finished',
      progress: run.state === 'ready' ? 1 : working ? (live?.told.progress ?? 0) : 0,
      ...(working && run.slots.some((s) => s.late) ? { adding: true } : {}),
      ...(working && live ? { eta: live.told.eta, ...(live.told.late ? { late: true } : {}) } : {}),
      clips: {
        there: run.slots.length - missing.length,
        of: run.slots.length,
        missing,
        ...(lost ? { lost } : {}),
      },
      ...(run.error ? { error: run.error } : {}),
      ...(run.revision !== undefined ? { revision: run.revision } : {}),
      since: run.since,
    }
  }

  /** Why a reel that was ready is being made again. */
  #addingNote(run: Run): string {
    const late = run.slots.filter((s) => s.late)
    const kinds = new Set(
      late.map((s) => (s.assetId ? this.#d.store.getAsset(s.assetId)?.kind : undefined)),
    )
    const [kind] = kinds.size === 1 ? kinds : []
    const what = kind === 'image' ? 'photo' : kind === 'video' ? 'video' : 'clip'
    return late.length === 1
      ? `Adding the ${what} that arrived late`
      : `Adding ${late.length} ${what}s that arrived late`
  }

  status(projectId: string): ReelStatus | undefined {
    const run = this.#get(projectId)
    return run && this.#status(run)
  }

  statuses(): Map<string, ReelStatus> {
    return new Map(
      this.#all().flatMap((r) => {
        const s = this.#status(r)
        return s ? [[r.projectId, s] as const] : []
      }),
    )
  }

  /** Told when a reel becomes ready or fails, and when it waits for clips nobody is sending. */
  onDone(cb: (s: ReelStatus) => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  #say(run: Run): void {
    const status: ReelStatus = this.#status(run) ?? {
      projectId: run.projectId,
      run: run.run,
      state: 'cancelled',
      message: '',
      progress: 0,
      since: run.since,
    }
    const text = JSON.stringify(status)
    if (this.#said.get(run.projectId) === text) return
    this.#said.set(run.projectId, text)
    this.#d.bus.emit({ type: 'reel', reel: status })
  }

  #tellDone(run: Run): void {
    const s = this.#status(run)
    if (s) for (const cb of this.#listeners) cb(s)
  }

  /* ------------------------------------------------------------ what the phone asks for */

  /** False on an installation without the app's code: the phone then edits itself. */
  async able(): Promise<boolean> {
    return this.#load().then(
      () => true,
      () => false,
    )
  }

  #load(): Promise<Headless> {
    this.#headless ??= (this.#d.load ?? (() => import('../../../web/src/headless.ts')))().then(
      (h) => {
        h.rememberIn({
          get: (key) => this.#memory()[key] ?? [],
          set: (key, value) =>
            this.#d.store.setSetting(MEMORY_KEY, { ...this.#memory(), [key]: value }),
        })
        return h
      },
    )
    this.#headless.catch((err: unknown) => {
      this.#headless = undefined
      this.#d.log.warn({ err }, 'reels cannot be made on this computer')
    })
    return this.#headless
  }

  #memory(): Record<string, unknown> {
    return this.#d.store.getSetting<Record<string, unknown>>(MEMORY_KEY) ?? {}
  }

  /** Makes the reel from `clips` (in order; none: from what is in it). Replaces an earlier wish. */
  make(projectId: string, options: MakeOptions, clips: readonly MakeClip[] = []): ReelStatus {
    const before = this.#get(projectId)
    if (before?.jobId) this.#d.queue().cancel(before.jobId)
    const run: Run = {
      projectId,
      run: newId('r'),
      state: 'waiting',
      since: new Date().toISOString(),
      options,
      slots: clips.map((c) => ({ ...c })),
    }
    this.#live.delete(projectId)
    this.#d.store.db
      .prepare('UPDATE reel_runs SET outcome = NULL WHERE project_id = ?')
      .run(projectId)
    this.#put(run)
    this.#proceed(run)
    return this.#status(run)!
  }

  /** The file for one place has arrived. Repeating it changes nothing. */
  fill(place: UploadPlace, assetId: string): void {
    const run = this.#get(place.projectId)
    const slot = run?.slots[place.slot]
    if (!run || !slot || slot.assetId) return
    slot.assetId = assetId
    if (slot.out === 'late') {
      delete slot.out
      if (run.state === 'ready') run.known = true
      this.#reopen(run)
    }
    // Given up and here after all: it goes in, unless the edit is under way without it.
    if (slot.out === 'dropped' && run.state === 'waiting') delete slot.out
    if (run.state === 'waiting' && run.edited) {
      // It was made and is waiting for this one, or its creator has gone on with it.
      if (this.#d.store.getProject(run.projectId)?.revision === run.revision) {
        delete run.edited
        for (const s of run.slots) delete s.late
        run.adding = true
      } else run.state = 'cancelled'
    }
    if (run.adding) slot.late = true
    this.#put(run)
    this.#proceed(run)
  }

  /** What was made without the late clips is made again with them. */
  #reopen(run: Run): void {
    if (run.state === 'waiting' || run.state === 'cancelled') return
    const { jobId } = run
    delete run.jobId
    delete run.error
    for (const s of run.slots) if (s.out === 'late') delete s.out
    run.run = newId('r')
    this.#enter(run, 'waiting')
    if (jobId) this.#d.queue().cancel(jobId)
  }

  /**
   * Clips for a reel that still waits, or that was made without some: these are sent now, and
   * `clips` more, whose places are returned.
   */
  expect(projectId: string, clips: number): number[] {
    const run = this.#get(projectId)
    if (!run || (run.state !== 'waiting' && !run.slots.some((s) => s.out === 'late'))) return []
    delete run.known
    this.#reopen(run)
    const from = run.slots.length
    for (let i = 0; i < clips; i++) run.slots.push({})
    delete run.reminded
    this.#put(run)
    this.#say(run)
    return Array.from({ length: clips }, (_, i) => from + i)
  }

  /** Without the clips that did not arrive. */
  goOn(projectId: string): void {
    const run = this.#get(projectId)
    if (run) this.#without(run, 'dropped')
  }

  #without(run: Run, out: 'dropped' | 'late'): void {
    for (const s of run.slots) if (!s.assetId && (!s.out || s.out === 'late')) s.out = out
    // It was made without them before.
    if (run.state === 'waiting' && run.edited) return this.#enter(run, 'ready')
    this.#put(run)
    if (run.state === 'waiting') this.#proceed(run)
    else this.#say(run)
  }

  /** No edit. The clips stay, and the ones on their way still go in. */
  cancel(projectId: string): void {
    const run = this.#get(projectId)
    if (!run || (run.state !== 'waiting' && run.state !== 'working')) return
    const { jobId } = run
    delete run.jobId
    if (run.adding) {
      // The reel is there, only without them.
      for (const s of run.slots)
        if (s.late && s.clipId) {
          delete s.clipId
          s.out = 'dropped'
        }
      delete run.adding
      run.edited = true
      this.#enter(run, 'ready')
    } else this.#enter(run, 'cancelled')
    if (jobId) this.#d.queue().cancel(jobId)
  }

  again(projectId: string): void {
    const run = this.#get(projectId)
    if (!run || run.state !== 'failed') return
    delete run.error
    run.state = 'waiting'
    this.#proceed(run)
  }

  outcome(projectId: string): string | undefined {
    const row = this.#d.store.db
      .prepare('SELECT outcome FROM reel_runs WHERE project_id = ?')
      .get(projectId) as { outcome: string | null } | undefined
    return row?.outcome ?? undefined
  }

  /**
   * The host has put a reel right that nobody worked on (media/upright.ts): what is known of the
   * reel at revision `from` is true of it at `to`, and Undo leads to a version put right as well.
   */
  corrected(projectId: string, from: number, to: number, fix: (p: Project) => unknown): void {
    const run = this.#get(projectId)
    if (run?.revision === from) this.#put({ ...run, revision: to })
    const text = this.outcome(projectId)
    if (!text) return
    const outcome = JSON.parse(text) as ReelOutcome
    if (outcome.revision === from) outcome.revision = to
    fix(outcome.before)
    this.#keep(projectId, outcome)
  }

  /** The project is gone. */
  forget(projectId: string): void {
    this.#d.store.db.prepare('DELETE FROM reel_runs WHERE project_id = ?').run(projectId)
    this.#live.delete(projectId)
    this.#said.delete(projectId)
  }

  /* ------------------------------------------------------------ clips into the reel */

  /** Puts what can be read into the reel, and starts the edit once every clip is there. */
  #proceed(run: Run): void {
    this.#place(run)
    if (run.state === 'waiting' && run.slots.every((s) => s.assetId || s.out)) {
      const job = this.#d
        .queue()
        .enqueue('autoedit', { run: run.run }, { projectId: run.projectId })
      run.jobId = job.id
      this.#begin(run)
      this.#enter(run, 'working')
    } else this.#say(run)
  }

  #place(run: Run): void {
    const { store, bus, log } = this.#d
    const open = run.slots.filter((s) => s.assetId && !s.clipId && !s.out)
    if (!open.length) return
    const now = store.getProject(run.projectId)
    if (!now) return
    const outcome = run.adding ? this.#made(run) : undefined
    const project = outcome ? base(outcome, now) : now
    let changed = false
    for (const slot of open) {
      const asset = store.getAsset(slot.assetId!)
      const read = asset && (asset.kind === 'image' ? !!asset.width : (asset.duration ?? 0) > 0)
      if (asset && !read && asset.thumbnails !== 'failed') continue
      changed = true
      if (asset?.kind === 'image' && maybePaper(run) && run.slots.length >= PAPER_FROM)
        soonPaper.add(asset.id)
      try {
        if (!asset || !read) throw new Error('the file could not be read')
        slot.clipId = this.#insert(project, run, slot, asset)
      } catch (err) {
        log.warn({ err, assetId: slot.assetId }, 'clip left out of a reel')
        slot.out = 'unreadable'
      }
    }
    if (!changed) return
    const placed = open.some((s) => s.clipId)
    if (outcome) {
      this.#put(run)
      return this.#keep(run.projectId, { ...outcome, before: project })
    }
    const revision = store.transaction(() => {
      this.#put(run)
      return placed
        ? store.saveProject({ ...project, updatedAt: new Date().toISOString() }, project.revision)
        : undefined
    })
    if (revision !== undefined)
      bus.emit({ type: 'project', projectId: run.projectId, revision, origin: HOST_ORIGIN })
  }

  /** (Bytes stay packed.) */
  #made(run: Run): ReelOutcome | undefined {
    const text = this.outcome(run.projectId)
    return text ? (JSON.parse(text) as ReelOutcome) : undefined
  }

  #keep(projectId: string, outcome: ReelOutcome): void {
    this.#d.store.db
      .prepare('UPDATE reel_runs SET outcome = ? WHERE project_id = ?')
      .run(JSON.stringify(outcome), projectId)
  }

  #insert(p: Project, run: Run, slot: Slot, asset: Asset): string {
    if (slot.soundtrack)
      return insertMusicClip(p, {
        asset: { ...asset, kind: 'audio' },
        length: slot.soundtrack.length,
        ...(slot.soundtrack.start === 'start' ? { sourceStart: 0 } : {}),
        replaceExisting: false,
      }).id
    if (asset.kind === 'audio') return insertAudioClip(p, { asset, at: 0 }).id
    // After the last one before it that is in the reel, wherever the creator has moved it.
    const main = mainTrack(p)
    const earlier = run.slots.slice(0, run.slots.indexOf(slot)).map((s) => s.clipId)
    const at = main.clips.findLastIndex((c) => earlier.includes(c.id))
    const first = !earlier.some(Boolean)
    return insertMediaClip(p, {
      trackId: main.id,
      asset,
      index: at < 0 && !first ? main.clips.length : at + 1,
    }).id
  }

  /* ------------------------------------------------------------ life of the server */

  start(): void {
    this.#off = this.#d.bus.subscribe((e) => this.#hear(e))
    this.#timer = setInterval(() => this.#tick(), TICK_MS)
    this.#timer.unref()
    for (const run of this.#all(true)) {
      if (run.state === 'waiting' || run.state === 'cancelled') this.#proceed(run)
      if (run.state !== 'working') continue
      const job = run.jobId ? this.#d.queue().active(run.jobId) : undefined
      if (job) this.#begin(run)
      else {
        run.error = 'It was interrupted too often'
        this.#enter(run, 'failed')
        this.#tellDone(run)
      }
    }
  }

  /** The routes are there: jobs that asked for them go on. */
  attach(app: FastifyInstance): void {
    this.#app?.(app)
  }

  /** Before the routes close: an edit that loses them would go on without a song. */
  stop(): void {
    this.#stopping = true
    clearInterval(this.#timer)
    this.#off?.()
  }

  /** A file for a reel is about to be sent. */
  coming(kind: AssetKind | undefined): void {
    if (kind !== 'image') return
    if (!this.#d.warm || this.#warming !== undefined) return
    const from = Date.now()
    this.#warming = from
    this.#d
      .warm()
      .then(() => {
        const ms = Date.now() - from
        // Quicker: it was loaded already.
        if (ms > WARM_FROM_MS) this.timings.record('warm', 0, ms)
      })
      .catch((err: unknown) => this.#d.log.warn({ err }, 'cut-outs not warmed up'))
      .finally(() => {
        this.#warming = undefined
        this.#warm = Date.now()
      })
  }

  /** Unless photos for another reel are still to come or being cut out. */
  #cool(): void {
    const { store, cool } = this.#d
    if (!cool || this.#warming !== undefined) return
    if (store.listJobs({ active: true }).some((j) => LOOKS.has(j.kind) || CUTS.has(j.kind))) return
    if (this.#all(true).some((r) => r.state === 'waiting' && !r.reminded)) return
    cool()
  }

  #hear(e: ServerEvent): void {
    if (e.type === 'asset') {
      if (e.asset.kind === 'video')
        for (const run of this.#all(true))
          if (run.slots.some((s) => s.assetId === e.asset.id)) {
            this.#listen(run)
            this.#scan(run)
          }
      if (!e.asset.width && !e.asset.duration && e.asset.thumbnails !== 'failed') return
      for (const run of this.#all(true))
        if (run.slots.some((s) => s.assetId === e.asset.id && !s.clipId && !s.out)) {
          this.#place(run)
          this.#say(run)
        }
    } else if (e.type === 'job' && isFinal(e.job)) {
      if (e.job.kind === 'autoedit') return this.#jobEnded(e.job)
      if (e.job.assetId && COUNTED.has(e.job.kind))
        this.#learn(e.job, this.#d.store.getAsset(e.job.assetId))
      if (e.job.assetId && PAPER_AFTER.has(e.job.kind)) this.#lookedAt(e.job)
    }
  }

  /** The job says how it ended; `ready` was written by itself. */
  #jobEnded(job: Job): void {
    const run = job.projectId ? this.#get(job.projectId) : undefined
    if (!run || run.jobId !== job.id || run.state !== 'working' || job.status === 'done') return
    if (job.status === 'cancelled') return this.#enter(run, 'cancelled')
    run.error = job.error ?? 'Something went wrong'
    this.#enter(run, 'failed')
    this.#tellDone(run)
  }

  /* ------------------------------------------------------------ the time left */

  #begin(run: Run): void {
    const live: Live = {
      phase: run.edited ? 'finish' : 'look',
      message: run.edited ? 'Finishing' : 'Looking at your clips',
      beside: {},
      paper: this.#early.get(run.projectId) ?? new AbortController(),
      owed: 0,
      waiting: false,
      countdown: new Countdown(),
      told: { eta: 0, late: false, progress: 0 },
    }
    this.#live.set(run.projectId, live)
    this.#early.delete(run.projectId)
    this.#clock(run, live)
  }

  /**
   * The phone was put away before everything was sent. With nearly all of it here the reel is
   * made; otherwise only its owner can change that, and is told.
   */
  #remind(): void {
    const { db } = this.#d.store
    const since = new Date(Date.now() - (this.#d.waits?.clips ?? CLIPS_WAIT_MS)).toISOString()
    const silent = db
      .prepare(
        `SELECT data FROM reel_runs r
         WHERE data ->> '$.state' = 'waiting' AND updated_at < ?
         AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.project_id = r.project_id AND u.updated_at >= ?)`,
      )
      .all(since, since) as { data: string }[]
    for (const { data } of silent) {
      const run = JSON.parse(data) as Run
      const missing = run.slots.filter((s) => !s.assetId && !s.out)
      if (!missing.length) continue
      if (missing.length <= run.slots.length * MAY_LACK && !missing.some((s) => s.soundtrack)) {
        this.#without(run, 'late')
        continue
      }
      if (run.reminded) continue
      run.reminded = true
      this.#put(run)
      this.#tellDone(run)
    }
  }

  /** When a job really began: a cut-out first waits until its model is loaded. */
  #from(j: Job): number {
    const at = Date.parse(j.startedAt!)
    if (j.kind !== 'matte') return at
    return Math.max(at, this.#warming === undefined ? this.#warm : Date.now())
  }

  /** Only from what the creator sent: the cut-outs an edit makes are small and quick. */
  #learn(job: Job, asset: Asset | undefined): void {
    if (!asset || asset.id.startsWith('paper-')) return
    const startedAt = job.startedAt && new Date(this.#from(job)).toISOString()
    this.timings.learn({ ...job, startedAt }, sizeFor(job.kind, asset), timed(job.kind, asset))
  }

  #tick(): void {
    if (this.#ticks++ % REMIND_TICKS === 0) this.#remind()
    for (const [id, live] of this.#live) {
      const run = this.#get(id)
      if (run?.state !== 'working') {
        live.paper.abort()
        this.#live.delete(id)
        continue
      }
      this.#clock(run, live)
      this.#say(run)
    }
  }

  #clock(run: Run, live: Live): void {
    const told = live.countdown.tell(this.#left(run, live))
    // As long as the look may still be one of paper, it is not nearly done.
    const some = run.slots.filter((s) => !s.out).length >= PAPER_FROM && maybePaper(run)
    const open = some && live.phase !== 'finish' && !live.beside.paper
    const eta = open ? Math.max(OPEN_LEAST_S, told.eta) : told.eta
    // Coarse, and never back: not every second is news for a phone.
    live.told = {
      ...told,
      progress: Math.max(live.told.progress, Math.floor(told.progress * 50) / 50),
      eta: Math.abs(eta - live.told.eta) >= 3 || eta < 10 ? eta : live.told.eta,
    }
  }

  /** Milliseconds, from what is queued now and what such an edit took before. */
  #left(run: Run, live: Live): number {
    const { store } = this.#d
    const jobs = this.#jobsOf(run, COUNTED)
    const byClass = new Map<ResourceClass, number>()
    const pace = this.timings.pace()
    const add = (kind: JobKind, asset: Asset | undefined, done = 0) => {
      const c = CLASS[kind] ?? 'cpu'
      const ms =
        (pace * this.timings.left(timed(kind, asset), sizeFor(kind, asset), done / pace)) /
        DEFAULT_CONCURRENCY[c]
      byClass.set(c, (byClass.get(c) ?? 0) + ms)
    }
    const newest = new Map<ResourceClass | undefined, string>()
    for (const j of jobs) {
      const c = CLASS[j.kind]
      if ((newest.get(c) ?? '') < j.createdAt) newest.set(c, j.createdAt)
    }
    // Also what is before them in the same queue, for another reel.
    const mine = new Set(jobs.map((j) => j.id))
    const ahead = store
      .listJobs({ active: true })
      .filter(
        (j) =>
          !mine.has(j.id) && COUNTED.has(j.kind) && j.createdAt < (newest.get(CLASS[j.kind]) ?? ''),
      )
    for (const j of [...jobs, ...ahead])
      add(
        j.kind,
        j.assetId ? store.getAsset(j.assetId) : undefined,
        j.startedAt ? Math.max(0, Date.now() - this.#from(j)) : 0,
      )
    const has = new Set(jobs.map((j) => `${j.kind}:${j.assetId}`))
    // Steps that only follow from the ones under way.
    let unseen = 0
    let last = 0
    if (live.phase === 'look')
      for (const s of run.slots) {
        const a = s.assetId && !s.out ? store.getAsset(s.assetId) : undefined
        if (!a || a.kind === 'audio' || a.thumbnails !== 'pending') continue
        if (!has.has(`thumbnails:${a.id}`)) add('thumbnails', a)
        if (a.kind === 'video') {
          if (!has.has(`proxy:${a.id}`)) add('proxy', a)
        } else {
          add('head', a)
          unseen++
        }
      }
    // Few photos are worth cutting out, and which is only known once they are looked at.
    if (unseen) {
      // Only so many are ahead of the photos; the edit does not wait for the others.
      const ahead = jobs.filter((j) => j.kind === 'matte').length
      const more = Math.min(this.#toCut(run), CUT_AHEAD - ahead)
      const each = (pace * this.timings.expect('matte', 0)) / DEFAULT_CONCURRENCY.ai
      if (more > 0) {
        byClass.set('ai', (byClass.get('ai') ?? 0) + Math.min(more, unseen) * each)
        last = each
      }
    }
    // Where the cuts of a video are is looked for in its light copy, before the edit.
    const [scan, scans] =
      live.phase === 'look' && run.options.by !== 'pro'
        ? this.#videos(run)
            .filter((a) => a.scenes === undefined && !has.has(`scenes:${a.id}`))
            .reduce(
              ([ms, n], a) => [
                ms + pace * this.timings.expect('scenes', sizeFor('scenes', a)),
                n + 1,
              ],
              [0, 0],
            )
        : [0, 0]
    // No cut-out starts before its model is loaded, which is itself what makes the rest slow.
    if (this.#warming !== undefined && byClass.has('ai'))
      byClass.set(
        'ai',
        byClass.get('ai')! + this.timings.left('warm', 0, Date.now() - this.#warming),
      )
    const rest = live.phase === 'finish' ? 0 : this.#editLeft(run, live)
    const of = (c: ResourceClass) => byClass.get(c) ?? 0
    // Photos are cut out while the others are still looked at; then the edit comes. Videos are
    // made lighter beside all that.
    const looks = Math.max(
      Math.max(of('cpu') + scan / DEFAULT_CONCURRENCY.cpu, of('io')) + last,
      of('ai'),
    )
    const beside = of('gpu-proxy')
    const light = scans ? beside + scan / Math.min(scans, DEFAULT_CONCURRENCY.cpu) : 0
    const all = Math.max(looks + rest, light + rest, beside)
    return live.phase === 'look' ? all * UNSURE : all
  }

  /** The cut is planned while the song is fetched: the longer of the two counts. */
  #editLeft(run: Run, live: Live): number {
    const { beside, editing } = live
    const pace = this.timings.pace()
    const cut =
      pace * this.timings.left('plan', this.#size(run), editing ? (Date.now() - editing) / pace : 0)
    const { song } = beside
    const read = pace * this.timings.expect('probe:audio', 0)
    // Not asked for by now: this one does without.
    const none = song ? song.to !== undefined : editing !== undefined || !this.#findsSong(run)
    const rest = Math.max(
      // How loud it is is measured beside the edit, and has to be known in the end.
      song?.to !== undefined
        ? this.#probing(live.song, pace)
        : none
          ? 0
          : this.timings.left('song', 0, song ? Date.now() - song.from : 0) + read,
      this.#paperLeft(run, live),
    )
    return live.waiting ? rest : Math.max(cut, rest)
  }

  /** How long the song is still listened to. */
  #probing(assetId: string | undefined, pace: number): number {
    const job = assetId
      ? this.#d.store.listJobs({ assetId, active: true }).find((j) => j.kind === 'probe')
      : undefined
    if (!job) return 0
    const past = job.startedAt ? Date.now() - Date.parse(job.startedAt) : 0
    return pace * this.timings.left('probe:audio', 0, past / pace)
  }

  /**
   * How long the edit still waits for paper. Which look is the best is only known when it has
   * seen all photos, and few reels are of paper: until then only one asked for in words counts.
   */
  #paperLeft(run: Run, live: Live): number {
    const { paper } = live.beside
    if (paper?.to) return 0
    if (!paper && (live.editing || !wantsHandmade(run.options.words))) return 0
    const size = paper?.size ?? this.#unprinted(run)
    const past = paper ? Date.now() - paper.from : 0
    // The clock runs on whatever else is quick at the moment.
    const pace = Math.max(1, this.timings.pace())
    const left = pace * this.timings.left('paper', size, past / pace)
    return Math.max(0, Math.min(left, PAPER_WAIT_MS + live.owed - past))
  }

  /** The pieces a handmade edit would still have to wait for. */
  #unprinted(run: Run): number {
    const { store } = this.#d
    const photos = this.#printed(run)
    const prints = photos.filter((a) => !store.getAsset(tornId(a.id))).length
    const clear = photos.filter((a) => canCutOut(a.subject)).length
    const cut = photos.filter(
      ({ id, matte }) => matte?.version !== undefined && store.getAsset(cutId(id, matte.version)),
    ).length
    return prints + Math.max(0, Math.min(ENOUGH_CUT, clear) - cut)
  }

  /** How many photos are still to be cut out for a handmade edit, by those looked at so far. */
  #toCut(run: Run): number {
    if (!cutsAnything(this.#d.paths)) return 0
    const photos = this.#photos(run)
    const seen = photos.filter((a) => a.subject)
    const clear = seen.filter((a) => canCutOut(a.subject)).length
    const share = seen.length < SEEN ? 0.5 : clear / seen.length
    const most = Math.min(ENOUGH_CUT, Math.round(photos.length * share))
    return Math.max(0, most - photos.filter((a) => a.matte).length)
  }

  #photos({ slots }: Run): Asset[] {
    const ids = new Set(slots.flatMap((s) => (s.assetId && !s.out ? [s.assetId] : [])))
    return [...ids]
      .flatMap((id) => this.#d.store.getAsset(id) ?? [])
      .filter((a) => a.kind === 'image')
  }

  /** Photos the edit wants on paper. */
  #printed(run: Run): Asset[] {
    if (!maybePaper(run)) return []
    const photos = this.#photos(run)
    return photos.length < PAPER_FROM ? [] : photos
  }

  /** Notes how long something beside the edit takes. */
  async #beside<T>(id: string, kind: Beside, size: number, work: () => Promise<T>): Promise<T> {
    const live = this.#live.get(id)
    const b = { from: live?.beside[kind]?.from ?? Date.now(), size }
    if (live) live.beside[kind] = b
    try {
      return await work()
    } finally {
      if (live?.beside[kind] === b) live.beside[kind] = { ...b, to: Date.now() }
    }
  }

  /**
   * Every photo as a print, while its subject is cut out: the edit asks for them all at once.
   * Nothing of it goes on when the edit does without.
   */
  #print(run: Run): void {
    const photos = this.#printed(run).filter((a) => !this.#d.store.getAsset(tornId(a.id)))
    if (photos.length) this.#paper(run, photos)
  }

  /**
   * A photo of a reel being made is known well enough for its print, or its subject is separated:
   * its pieces are made at once, while the others are still looked at.
   */
  #lookedAt({ kind, assetId }: Job): void {
    const photo = this.#d.store.getAsset(assetId!)
    // Where an animal looks at us decides how it is torn, and is found next.
    if (!photo?.subject || (kind === 'thumbnails' && looksCloser(photo))) return
    for (const run of this.#all(true))
      if ((run.state === 'working' || run.state === 'waiting') && !run.edited)
        if (maybePaper(run) && run.slots.length >= PAPER_FROM)
          if (run.slots.some((s) => s.assetId === photo.id && !s.out)) {
            this.#paper(run, [photo])
            this.#cutNext(run)
          }
  }

  /**
   * While photos are still looked at, the clearest of those seen so far is cut out next: a
   * handmade edit then has most of the cut-outs it wants when it begins.
   */
  #cutNext(run: Run): void {
    const { store, paths, queue } = this.#d
    if (!cutsAnything(paths)) return
    const photos = this.#photos(run)
    // Then the edit asks for those it wants.
    const seen = photos.every((a) => a.subject || a.thumbnails === 'failed')
    if (seen && run.state !== 'waiting') return
    const line = store.listJobs({ active: true }).filter((j) => j.kind === 'matte')
    const mine = new Set(line.map((j) => j.assetId))
    const had = photos.filter((a) => a.matte || mine.has(a.id)).length
    if (line.length >= CUT_AHEAD || had >= ENOUGH_CUT) return
    const [best] = photos
      .filter((a) => canCutOut(a.subject) && !a.matte && !mine.has(a.id))
      .toSorted((a, b) => b.subject!.confidence - a.subject!.confidence)
    if (best)
      queue().enqueue(
        'matte',
        { assetId: best.id, model: 'auto' },
        { assetId: best.id, priority: 70 },
      )
  }

  #paper(run: Run, photos: readonly Asset[]): void {
    const { store, paths, tools, bus, log } = this.#d
    const id = run.projectId
    const ends = this.#live.get(id)?.paper ?? this.#early.get(id) ?? new AbortController()
    if (!this.#live.has(id)) this.#early.set(id, ends)
    const { signal } = ends
    const d = {
      signal,
      paths,
      store,
      ffmpeg: tools.ffmpeg,
      onMade: (asset: Asset) => bus.emit({ type: 'asset', asset }),
    }
    void Promise.allSettled([sheets(d), ...photos.map((a) => piecesOf(d, a))]).then((made) => {
      for (const m of made)
        if (m.status === 'rejected' && !signal.aborted)
          log.warn({ err: m.reason as unknown }, 'no paper')
    })
  }

  #findsSong({ options, slots }: Run): boolean {
    return options.autoMusic !== false && !slots.some((s) => s.soundtrack && !s.out)
  }

  #size(run: Run): number {
    const p = this.#d.store.getProject(run.projectId)
    return p ? mainTrack(p).clips.length : run.slots.length
  }

  /** Running and queued jobs for anything in the reel, or on its way into it. */
  #jobsOf(run: Run, kinds: ReadonlySet<JobKind>): Job[] {
    const { store } = this.#d
    const p = store.getProject(run.projectId)
    const ids = p ? assetsOf(p) : new Set<string>()
    for (const s of run.slots) if (s.assetId && !s.out) ids.add(s.assetId)
    // An edit only uses the cut-outs that were there; the others are for its next version.
    const seen = p && run.edited ? seenCutOut(p) : ids
    return store
      .listJobs({ active: true })
      .filter(
        (j) =>
          kinds.has(j.kind) &&
          j.assetId !== undefined &&
          (j.kind === 'matte' ? seen : ids).has(j.assetId),
      )
  }

  /** Resolves when none of those jobs is left; false when that takes longer than `ms`. */
  #quiet(id: string, kinds: ReadonlySet<JobKind>, signal: AbortSignal, ms: number) {
    return new Promise<boolean>((resolve, reject) => {
      const end = (fn: () => void) => {
        clearTimeout(timer)
        clearInterval(poll)
        off()
        signal.removeEventListener('abort', aborted)
        fn()
      }
      const look = () => {
        const run = this.#get(id)
        const placing = run?.slots.some((s) => s.assetId && !s.clipId && !s.out)
        if (!run || (!placing && !this.#jobsOf(run, kinds).length)) end(() => resolve(true))
      }
      const aborted = () => end(() => reject(signal.reason as Error))
      const off = this.#d.bus.subscribe((e) => {
        if (e.type === 'job' && isFinal(e.job) && kinds.has(e.job.kind)) queueMicrotask(look)
      })
      const poll = setInterval(look, 2000)
      const timer = setTimeout(() => end(() => resolve(false)), ms)
      if (signal.aborted) return aborted()
      signal.addEventListener('abort', aborted, { once: true })
      look()
    })
  }

  /* ------------------------------------------------------------ the job */

  async handle(ctx: JobContext): Promise<void> {
    try {
      await this.#work(ctx)
    } catch (err) {
      // The server is closing: the queue is about to say so, and runs this again later.
      if (this.#stopping && !ctx.signal.aborted)
        await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve))
      throw err
    }
  }

  async #work(ctx: JobContext): Promise<void> {
    const { signal } = ctx
    const id = ctx.job.projectId!
    const mine = (): Run => {
      signal.throwIfAborted()
      const run = this.#get(id)
      if (!run || run.jobId !== ctx.job.id) throw new Error('This reel is made anew')
      return run
    }
    const enter = (phase: Live['phase'], message: string) => {
      if (!this.#live.has(id)) this.#begin(mine())
      const live = this.#live.get(id)!
      live.phase = phase
      live.message = message
      if (phase === 'edit') live.editing ??= Date.now()
    }
    const cap = this.#d.waits?.all ?? ALL_WAIT_MS
    if (!mine().edited) {
      enter('look', 'Looking at your clips')
      await this.#quiet(id, LOOKS, signal, cap)
      await this.#cutOuts(ctx, mine())
      await this.#cuts(mine(), signal, cap)
      const run = mine()
      const slots = run.slots.filter((s) => !s.soundtrack)
      if (slots.length && slots.every((s) => s.out)) throw new Error('No clip could be read')
      enter('edit', 'Editing')
      if (!this.#toCut(run)) this.#cool()
      const began = Date.now()
      const live = this.#live.get(id)!
      let alone = 0
      let since: number | undefined
      const done = await this.#edit(ctx, run, (message) => {
        // Cancelled or made anew: it still says something until it hears of that.
        if (this.#live.get(id) !== live) return
        enter('edit', message)
        if (since) alone += Date.now() - since
        const waiting = WAITS.has(message)
        since = waiting ? Date.now() : undefined
        live.waiting = waiting
        const { paper } = live.beside
        if (message === PAPER_LABEL && !paper) {
          // The handmade look it is: the time is told anew, once and together with that message.
          live.beside.paper = { from: Date.now(), size: this.#unprinted(run) }
          live.countdown = new Countdown()
          this.#clock(run, live)
          this.#say(run)
        } else if (paper && message !== PAPER_LABEL) paper.to ??= Date.now()
      })
      if (!done) {
        // The creator went on with it by hand: that is the reel now.
        const now = mine()
        delete now.jobId
        if (now.adding) for (const s of now.slots) if (s.late) delete s.clipId
        delete now.adding
        this.#enter(now, 'cancelled')
        return this.#proceed(now)
      }
      this.timings.record('plan', this.#size(run), Date.now() - began - alone)
      for (const [kind, b] of Object.entries(live.beside))
        if (b.to) this.timings.record(kind, b.size, b.to - b.from)
    }
    enter('finish', 'Finishing')
    this.#cool()
    this.#say(mine())
    if (!(await this.#quiet(id, NEEDS, signal, cap)))
      ctx.log.warn({ projectId: id }, 'reel called ready with work left')
    const run = mine()
    delete run.jobId
    for (const s of run.slots) delete s.late
    this.#enter(run, 'ready')
    if (!run.known) this.#tellDone(run)
  }

  #videos(run: Run): Asset[] {
    const { store } = this.#d
    return run.slots.flatMap((s) => {
      const a = s.assetId && !s.out ? store.getAsset(s.assetId) : undefined
      return a?.kind === 'video' ? [a] : []
    })
  }

  /** The cuts in a video, as soon as there is a light copy to look for them in. */
  #scan(run: Run): void {
    if (run.options.by === 'pro' || run.edited || run.state === 'cancelled') return
    for (const a of this.#videos(run)) {
      if (
        a.proxy === 'pending' ||
        a.proxy === 'processing' ||
        a.scenes !== undefined ||
        this.#scanned.has(a.id)
      )
        continue
      this.#scanned.add(a.id)
      this.#d
        .queue()
        .enqueue('scenes', { assetId: a.id, quick: true }, { assetId: a.id, priority: 12 })
    }
  }

  /**
   * What is said in a video, as soon as it is here. The edit asks for it anyway, and would wait
   * in line behind the photos that are cut out by then.
   */
  #listen(run: Run): void {
    if (run.options.by === 'pro' || run.edited || run.state === 'cancelled') return
    // (With another language, or the model for the graphics chip, the edit asks for it itself.)
    if ((run.options.language ?? 'auto') !== 'auto' || !findParakeet(this.#d.paths.models)) return
    for (const a of this.#videos(run)) {
      if (!a.duration || a.hasAudio === false || a.transcript || this.#heard.has(a.id)) continue
      this.#heard.add(a.id)
      this.#d.queue().enqueue('transcribe', { assetId: a.id }, { assetId: a.id, priority: 12 })
    }
  }

  /** Before the edit, which would otherwise look for them itself, in the large file. */
  async #cuts(run: Run, signal: AbortSignal, cap: number): Promise<void> {
    if (run.options.by === 'pro') return
    this.#listen(run)
    if (this.#videos(run).some((a) => a.scenes === undefined)) {
      await this.#quiet(run.projectId, new Set(['proxy']), signal, cap)
      this.#scan(run)
    }
    await this.#quiet(run.projectId, new Set(['scenes', 'transcribe']), signal, cap)
  }

  /** The clearest photos cut out before the edit, which can then use them. */
  async #cutOuts(ctx: JobContext, run: Run): Promise<void> {
    if (run.options.by === 'pro') return
    const { store, paths, queue } = { ...this.#d, queue: this.#d.queue() }
    const p = (run.adding && this.#made(run)?.before) || store.getProject(run.projectId)
    if (!p) return
    const h = await this.#load()
    const live = this.#live.get(run.projectId)
    const first = this.#d.waits?.cutOuts ?? CUT_OUTS_WAIT_MS
    if (live) live.owed = 0
    this.#print(run)
    if (cutsAnything(paths)) {
      const busy = new Set(this.#jobsOf(run, CUTS).map((j) => j.assetId))
      const photos = [
        ...new Set(mainTrack(p).clips.flatMap((c) => ('assetId' in c ? (c.assetId ?? []) : []))),
      ]
      const assets = photos.flatMap((id) => store.getAsset(id) ?? [])
      const has = (a: Asset) => a.matte !== undefined || busy.has(a.id)
      // Those made while the photos came are enough, unless the opening one, which has the title,
      // is not among them. A handmade reel is made of them: it gets the clearest.
      const enough =
        !wantsHandmade(run.options.words) &&
        assets.filter((a) => a.matte?.status === 'ready').length >= ENOUGH_AHEAD &&
        (!canCutOut(assets[0]?.subject) || has(assets[0]!))
      const clearest = h.worthCutting(assets).filter((id) => !busy.has(id))
      // Which look is the best is only known later. A handmade one gets that time then.
      if (enough && live && clearest.length > 0) live.owed = first
      if (!enough)
        for (const assetId of clearest)
          queue.enqueue('matte', { assetId, model: 'auto' }, { assetId, priority: 45 })
    }
    await this.#quiet(run.projectId, CUTS, ctx.signal, first)
  }

  /** Runs the app's edit on the project; false when the creator has reworked it. */
  async #edit(ctx: JobContext, run: Run, say: (message: string) => void): Promise<boolean> {
    const { store, bus, paths, packs } = this.#d
    const { signal } = ctx
    const id = run.projectId
    const [h, request] = [await this.#load(), await this.#request()]
    const now = store.getProject(id)
    if (!now) throw new Error('The project is gone')
    const last = run.adding ? this.#made(run) : undefined
    const project = last ? base(last, now) : now
    const editor = h.createEditorStore()
    const music = musicServiceFor(paths, this.#d.tools)
    editor.getState().load(project, await music.marked(store.listAssets()))
    const off = bus.subscribe((e) => {
      if (e.type === 'asset') editor.getState().upsertAsset(e.asset)
      // Nothing here is unsaved until the edit itself: theirs is simply the newer one.
      if (e.type === 'project' && e.projectId === id && !last) {
        const now = store.getProject(id)
        if (now) editor.getState().replaceProject(now)
      }
    })
    try {
      const { by, ...o } = run.options
      // One more photo is no other reel: it keeps the song it was heard with.
      const { music: heard, musicChoices } = (last?.result ?? {}) as Partial<AutoEditResult>
      const track = musicChoices?.find((t) => t.id === heard?.id)
      if (track) o.music = { ...o.music, track }
      const flow = {
        store: editor,
        signal,
        report: (_: number, message: string) => say(message.replace(/…$/, '')),
        jobs: {
          api: {
            createJob: (input: object) => request<Job>('POST', '/api/jobs', { body: input }),
            job: (job: string, s?: AbortSignal) =>
              request<Job>('GET', `/api/jobs/${job}`, s ? { signal: s } : {}),
            cancelJob: async (job: string) => {
              await request('POST', `/api/jobs/${job}/cancel`)
            },
          },
          events: {
            on: (_: 'job', cb: (e: { type: 'job'; job: Job }) => void) =>
              bus.subscribe((e) => {
                if (e.type === 'job') cb({ type: 'job', job: e.job })
              }),
          },
        },
      }
      const deps = this.#ports(h, request, id)
      let result: AutoEditResult | undefined
      try {
        if (by === 'pro') await h.layOutReel(flow, o, deps)
        else {
          const noSong = run.slots.some((s) => s.soundtrack && s.out)
          const { index, manifests } = packs.snapshot
          ;({ result } = await h.autoEdit(
            flow,
            {
              ...o,
              patient: true,
              paperMs: PAPER_WAIT_MS + (this.#live.get(id)?.owed ?? 0),
              language: spokenLanguage(project),
              llm: this.#d.llm?.() ?? llmStatus(paths).installed,
              ...(noSong ? { autoMusic: false } : {}),
              ...(index ? { packs: { index, manifests } } : {}),
            },
            deps,
          ))
        }
      } catch (err) {
        if ((err as { code?: string }).code === 'timeline_changed') return false
        throw err
      }
      signal.throwIfAborted()
      if (last && store.getProject(id)?.revision !== run.revision) return false
      // In the same turn as the edit was laid on the newest revision: nothing can come between.
      const after = editor.getState().project!
      editor.getState().undo()
      const before = editor.getState().project!
      const revision = store.transaction(() => {
        const next = store.saveProject(
          { ...after, updatedAt: new Date().toISOString() },
          before.revision,
        )
        const now = this.#get(id)
        if (now?.jobId !== ctx.job.id) throw new Error('This reel is made anew')
        now.edited = true
        now.revision = next
        delete now.adding
        this.#put(now)
        const {
          assets: _assets,
          words: _words,
          ...rest
        } = result ?? ({} as Partial<AutoEditResult>)
        const outcome: ReelOutcome = {
          revision: next,
          options: run.options,
          before,
          ...(result ? { result: rest } : {}),
        }
        store.db
          .prepare('UPDATE reel_runs SET outcome = ? WHERE project_id = ?')
          .run(JSON.stringify(outcome, packed), id)
        return next
      })
      off()
      bus.emit({ type: 'project', projectId: id, revision, origin: HOST_ORIGIN })
      return true
    } finally {
      off()
    }
  }

  /** The song library, with an eye on the clock, and a second try: catalogues can be slow to answer. */
  #music(h: Headless, request: Request, id: string): MusicPort {
    const music = h.musicOver(request)
    const timed = <T>(work: () => Promise<T>): Promise<T> => this.#beside(id, 'song', 0, work)
    return {
      suggest: (req, signal) =>
        timed(async () => {
          for (let i = 1; ; i++) {
            const tracks = await music.suggest(req, signal)
            if (tracks.length || i === SONG_TRIES) return tracks
            await h.sleep(this.#d.waits?.song ?? SONG_AGAIN_MS, signal)
          }
        }),
      import: (...song) =>
        timed(async () => {
          const got = await music.import(...song)
          const live = this.#live.get(id)
          if (live) live.song = got.asset.id
          return got
        }),
    }
  }

  #ports(h: Headless, request: Request, id: string): AutoEditDeps {
    const { tools, paths, store, bus, log } = this.#d
    return {
      sampleFilmstrips: sampleFilmstrips(tools.ffmpeg, paths, h.describeFrame),
      papers: async (assetIds, signal) => {
        // What is not there when the edit goes on comes too late: the prints begun before it too.
        const { paper } = this.#live.get(id) ?? {}
        signal.addEventListener('abort', () => paper?.abort(), { once: true })
        // Every edit waits for its best moments, few for cut-outs: one begun first held them up.
        const run = this.#get(id)
        const until = Date.now() + (run && this.#videos(run).length ? MOMENTS_MS : 0)
        const asked = () =>
          store
            .listJobs({ active: true })
            .some((j) => j.kind === 'highlights' && j.projectId === id)
        while (Date.now() < until && !asked()) await h.sleep(50, signal)
        return papersFor(
          {
            signal,
            paths,
            store,
            queue: this.#d.queue(),
            ffmpeg: tools.ffmpeg,
            onMade: (asset) => bus.emit({ type: 'asset', asset }),
            warn: (err) => log.warn({ err }, 'no paper'),
            waitMs: (this.#d.waits?.paper ?? CUTS_WAIT_MS) + (this.#live.get(id)?.owed ?? 0),
          },
          assetIds,
        )
      },
      music: this.#music(h, request, id),
      ideas: async () => reelIdeas(store),
      trends: h.trendsOver(request),
      soundBeats: (sound, signal) =>
        request('POST', '/api/trends/sounds/beats', { body: sound, signal }),
      waitForAsset: async (asset, signal) => {
        for (;;) {
          const a = store.getAsset(asset.id)
          if (a?.duration) return a
          if (!a || a.waveform === 'failed') throw new Error('The song cannot be read')
          await h.sleep(200, signal)
        }
      },
      // Asked for the song only: it is not ready before.
      waveform: (assetId, signal) =>
        this.#beside(id, 'song', 0, async () => {
          for (;;) {
            if (store.getAsset(assetId)?.waveform === 'ready')
              return request('GET', `/api/assets/${assetId}/waveform.json`, { signal })
            await h.sleep(200, signal)
          }
        }),
    }
  }

  /** The host's own routes, asked in the process: the same checks and answers as a phone's. */
  async #request(): Promise<Request> {
    const app = await this.#ready
    return async <T>(
      method: 'GET' | 'POST',
      url: string,
      { body, signal }: { body?: unknown; signal?: AbortSignal } = {},
    ): Promise<T> => {
      signal?.throwIfAborted()
      const res = await app.inject({
        method,
        url,
        headers: { [HOST_HEADER]: this.token },
        ...(body === undefined ? {} : { payload: body as object }),
        ...(signal ? { signal } : {}),
      })
      signal?.throwIfAborted()
      if (res.statusCode >= 400) {
        const said = res.headers['content-type']?.toString().includes('json')
          ? (res.json() as { error?: { message?: string } }).error?.message
          : undefined
        throw Object.assign(new Error(said ?? `${method} ${url} failed (${res.statusCode})`), {
          status: res.statusCode,
        })
      }
      return res.json<T>()
    }
  }
}

/** The queue is made before the maker, which needs it. */
export const reelJob = (maker: () => ReelMaker): JobDefinition => ({
  kind: 'autoedit',
  resource: 'edit',
  defaultPriority: 10,
  handler: (ctx) => maker().handle(ctx),
})
