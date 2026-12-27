/**
 * The time an export still takes, from its first second on: how long the last exports took on
 * this computer, and what FFmpeg says of its speed the further it is.
 */
import type { Job } from '@reelforge/core'
import { Countdown, fit, median } from '../reels/eta.ts'

/** Until this computer has made some, in milliseconds: at once, and per second of 1080p at 30. */
const FIRST = [10_000, 1_500] as const
/** The same for many layers. */
const FIRST_LAYERED = [20_000, 3_500] as const
/** The latest say how much longer one takes; how fast it is now, only the very last ones. */
const KEEP = 10
const NOW = 3
/** The poster, and the file put in its place. */
const END_MS = 1_500

export interface ExportSize {
  /** Microseconds. */
  duration: number
  width: number
  height: number
  fps?: number
  /** Many layers, rendered stretch by stretch: another kind of work. */
  layered?: boolean
}

const sizeOf = (e: ExportSize): number =>
  ((e.duration / 1e6) * (e.width * e.height) * (e.fps ?? 30)) / (1080 * 1920 * 30)

/** Milliseconds such an export takes, by the finished ones of its kind (newest first). */
export const exportTime = (jobs: readonly Job[], size: ExportSize): number => {
  const done = jobs
    .filter((j) => j.kind === 'export' && j.status === 'done' && j.startedAt && j.finishedAt)
    .flatMap((j) => {
      const r = j.result as Partial<ExportSize> | undefined
      // (Earlier versions did not say how many pictures a second it had.)
      if (!r?.duration || !r.width || !r.height || !r.fps || !r.layered !== !size.layered) return []
      const ms = Date.parse(j.finishedAt!) - Date.parse(j.startedAt!)
      return [{ size: sizeOf(r as ExportSize), ms }]
    })
    .slice(0, KEEP)
  const [base, each] = fit(done, size.layered ? FIRST_LAYERED : FIRST)
  const usual = (s: number): number => base + each * s
  // A new version can be a third faster from one save to the next.
  const pace = done.length
    ? median(done.slice(0, NOW).map((x) => x.ms / Math.max(1, usual(x.size))))
    : 1
  return usual(sizeOf(size)) * Math.min(4, Math.max(0.25, pace))
}

export interface TellLeft {
  (done?: number, rest?: number): number
  /** What to show at this moment, also when nothing new was reported. */
  shown(): { progress: number; eta: number | undefined; late: boolean }
}

/**
 * Answers with the microseconds to tell. `done` is the part of the picture that is encoded, and
 * `rest` what the encoder needs for the others at its speed; neither is there before it starts.
 */
export const exportLeft = (expected: number, now: () => number = Date.now): TellLeft => {
  const from = now()
  const countdown = new Countdown(now)
  let part = 0
  let encoding = false
  let progress = 0
  let end = from + expected
  let said: ReturnType<Countdown['tell']> | undefined
  let at = from
  const tell = (left: number): NonNullable<typeof said> => {
    at = now()
    end = at + left
    return (said = countdown.tell(left))
  }
  const report = (done = 0, rest?: number): number => {
    part = Math.max(part, done)
    encoding ||= rest !== undefined && done > 0
    const past = now() - from
    // Slow at first: the encoder's speed says little before it has got somewhere. Also when the
    // usual time is up by then: the first pictures would make minutes of a few seconds.
    const sure = Math.min(1, (done * 2) ** 2)
    const usual =
      past < expected || rest === undefined ? expected - past : Math.min(rest, past * (1 - done))
    const left = rest === undefined ? usual : rest * sure + usual * (1 - sure) + END_MS
    return tell(left).eta * 1_000_000
  }
  const shown: TellLeft['shown'] = () => {
    const s = said && now() - at < 900 ? said : tell(Math.max(0, end - now()))
    // A minute can pass before the first picture is done. Until then it moves by the clock, ever
    // slower, and never past the half; later never past half of what is not done yet.
    const p = encoding
      ? Math.min(s.progress, (1 + part) / 2)
      : 0.5 * (1 - Math.exp((from - now()) / Math.max(1000, expected)))
    progress = Math.max(progress, p)
    // The usual time is up: only the encoder can say how much longer.
    const eta = s.late && !(encoding && s.eta > 5) ? undefined : s.eta * 1_000_000
    return { progress, eta, late: s.late }
  }
  return Object.assign(report, { shown })
}
