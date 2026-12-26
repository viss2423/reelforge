/**
 * How long a reel still takes, from how long such work took on this computer before: every
 * finished job leaves its kind, its size and its time, and a countdown says it calmly.
 */
import type { Job } from '@reelforge/core'
import type { DatabaseSync, StatementSync } from 'node:sqlite'

/** Milliseconds: at once, and per unit of size (a photo, a second of video). */
type Line = readonly [base: number, each: number]

/** Until this computer has done some: measured on a laptop. */
const FIRST: Readonly<Record<string, Line>> = {
  probe: [300, 0],
  // How loud a song is, from its first second to its last.
  'probe:audio': [2000, 0],
  thumbnails: [1500, 20],
  head: [800, 0],
  matte: [2500, 6000],
  warm: [8000, 0],
  proxy: [1500, 150],
  // Videos: a second of 1080p at 30 frames counts as one, whatever is larger as more.
  'thumbnails:video': [1500, 40],
  'proxy:video': [1500, 80],
  scenes: [1500, 100],
  waveform: [500, 5],
  // A song: only its sound is made lighter.
  'proxy:audio': [1500, 20],
  beats: [1500, 10],
  plan: [3000, 150],
  song: [8000, 0],
  // Photos printed on paper, and their cut-outs laid beside them.
  prints: [1500, 1500],
  pieces: [1500, 300],
  // Not a time: how many of so many photos are worth cutting out, in thousandths.
  cuts: [500, 250],
}
const OTHER: Line = [2000, 50]
const KEEP = 60
/** What the computer does beside it can make everything slower for a while: how the last jobs did. */
const PACE_JOBS = 6
const PACE_MS = 90_000
/** Nothing to do in most cases: too short to tell a slow moment by. */
const PACE_FROM_MS = 200
/** Fewer than this say little: the first guess counts as much. */
const ENOUGH = 5

const median = (v: number[]): number => {
  const s = v.toSorted((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

/** The middle one, where those that take longer count for more. */
const middle = (v: { ratio: number; usual: number }[]): number => {
  const s = v.toSorted((a, b) => a.ratio - b.ratio)
  let half = s.reduce((n, x) => n + x.usual, 0) / 2
  return s.find((x) => (half -= x.usual) <= 0)?.ratio ?? 1
}

/** The line most of the measurements lie on (Theil and Sen: a few odd ones do not move it). */
export const fit = (v: readonly { size: number; ms: number }[], first: Line): Line => {
  if (!v.length) return first
  const slopes: number[] = []
  for (const [i, a] of v.entries())
    for (const b of v.slice(i + 1))
      if (Math.abs(b.size - a.size) > 0.5) slopes.push((b.ms - a.ms) / (b.size - a.size))
  // All of one size: what a larger one takes is still a guess.
  const each = slopes.length >= 3 ? Math.max(0, median(slopes)) : first[1]
  const base = Math.max(0, median(v.map((x) => x.ms - each * x.size)))
  if (v.length >= ENOUGH) return [base, each]
  const w = v.length / ENOUGH
  return [first[0] * (1 - w) + base * w, first[1] * (1 - w) + each * w]
}

export class Timings {
  readonly #add: StatementSync
  readonly #get: StatementSync
  readonly #trim: StatementSync
  readonly #lines = new Map<string, Line>()
  readonly #now: () => number
  #last: { at: number; ratio: number; usual: number }[] = []

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#now = now
    this.#add = db.prepare('INSERT INTO timings (kind, size, ms, at) VALUES (?, ?, ?, ?)')
    this.#get = db.prepare(
      'SELECT size, ms FROM timings WHERE kind = ? ORDER BY rowid DESC LIMIT ?',
    )
    this.#trim = db.prepare(
      'DELETE FROM timings WHERE kind = ? AND rowid NOT IN (SELECT rowid FROM timings WHERE kind = ? ORDER BY rowid DESC LIMIT ?)',
    )
  }

  record(kind: string, size: number, ms: number): void {
    if (!(ms >= 0) || !Number.isFinite(size)) return
    this.#add.run(kind, size, Math.round(ms), new Date().toISOString())
    this.#trim.run(kind, kind, KEEP)
    this.#lines.delete(kind)
  }

  /** Milliseconds such work takes here. */
  expect(kind: string, size: number): number {
    let line = this.#lines.get(kind)
    if (!line) {
      const rows = this.#get.all(kind, KEEP) as { size: number; ms: number }[]
      line = fit(rows, FIRST[kind] ?? OTHER)
      this.#lines.set(kind, line)
    }
    return line[0] + line[1] * size
  }

  /**
   * What is left of work that has been going on for `past`: as long as such work still took that
   * had got this far. (A song that is not there after two seconds is being downloaded.)
   */
  left(kind: string, size: number, past: number): number {
    const line = Math.max(1, this.expect(kind, size))
    if (past <= 0) return line
    const rows = this.#get.all(kind, KEEP) as { size: number; ms: number }[]
    const totals = rows.map((r) => (r.ms / Math.max(1, this.expect(kind, r.size))) * line)
    const longer = totals.filter((ms) => ms > past)
    if (longer.length) return median(longer) - past
    // Longer than ever before: then it will not be over in a moment either.
    return Math.max(line - past, past * 0.4)
  }

  /** How much longer than usual work takes at the moment (1: as usual). */
  pace(): number {
    const since = this.#now() - PACE_MS
    const last = this.#last.filter((x) => x.at > since)
    return last.length < 3 ? 1 : Math.min(4, Math.max(0.5, middle(last)))
  }

  /** What a finished job took. */
  learn(job: Job, size: number, kind: string = job.kind): void {
    if (job.status !== 'done' || !job.startedAt || !job.finishedAt) return
    const ms = Date.parse(job.finishedAt) - Date.parse(job.startedAt)
    const usual = this.expect(kind, size)
    if (usual >= PACE_FROM_MS && ms >= PACE_FROM_MS)
      this.#last = [...this.#last, { at: this.#now(), ratio: ms / usual, usual }].slice(-PACE_JOBS)
    this.record(kind, size, ms)
  }
}

/** Behind by this much of what was expected at first, and it is said. */
const LATE = 1.4
const LATE_MS = 8_000
/** Nobody believes a last second that lasts longer than this. */
const UP_MS = 3_000

/**
 * What is left as a person is told it: it runs down with the clock, follows better news at
 * once a little, and puts off the end only when it is clearly wrong.
 */
export class Countdown {
  readonly #now: () => number
  #start: number | undefined
  #first = 0
  /** The end the estimates point to, on average, and the one that was told. */
  #seen = 0
  #end = 0
  /** Since when the time that was told is up. */
  #up: number | undefined
  #late = false

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** `left`: the estimate (ms). Answers with seconds to say, and whether it is overdue. */
  tell(left: number): { eta: number; late: boolean; progress: number } {
    const now = this.#now()
    const end = now + Math.max(0, left)
    if (this.#start === undefined) {
      this.#start = now
      this.#first = Math.max(1000, left)
      this.#seen = this.#end = end
    } else {
      // The estimates swing from one moment to the next: their average is what counts.
      this.#seen += (end - this.#seen) * 0.25
      const off = this.#seen - this.#end
      const shown = Math.max(0, this.#end - now)
      if (off < 0) this.#end += off * 0.5
      else if (off > Math.max(4000, shown * 0.25)) this.#end += off * 0.25
    }
    const past = now - this.#start
    const eta = Math.max(1000, this.#end - now)
    if (this.#end - now > 1500) this.#up = undefined
    else this.#up ??= now
    this.#late ||=
      past > this.#first * LATE + LATE_MS || (this.#up !== undefined && now - this.#up > UP_MS)
    return {
      eta: Math.round(eta / 1000),
      late: this.#late,
      progress: Math.min(0.99, past / (past + eta)),
    }
  }
}
