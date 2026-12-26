/**
 * The time an export still takes, from its first second on: how long the last exports took on
 * this computer, and what FFmpeg says of its speed the further it is.
 */
import type { Job } from '@reelforge/core'
import { Countdown, fit } from '../reels/eta.ts'

/** Until this computer has made some, in milliseconds: at once, and per second of 1080p at 30. */
const FIRST = [10_000, 1_500] as const
const KEEP = 30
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
    .slice(0, KEEP)
    .flatMap((j) => {
      const r = j.result as Partial<ExportSize> | undefined
      if (!r?.duration || !r.width || !r.height || !r.layered !== !size.layered) return []
      const ms = Date.parse(j.finishedAt!) - Date.parse(j.startedAt!)
      return [{ size: sizeOf(r as ExportSize), ms }]
    })
  const [base, each] = fit(done, FIRST)
  return base + each * sizeOf(size)
}

export type TellLeft = (done?: number, rest?: number) => number

/**
 * Answers with the microseconds to tell. `done` is the part of the picture that is encoded, and
 * `rest` what the encoder needs for the others at its speed; neither is there before it starts.
 */
export const exportLeft = (expected: number, now: () => number = Date.now): TellLeft => {
  const from = now()
  const countdown = new Countdown(now)
  return (done = 0, rest) => {
    const usual = expected - (now() - from)
    // Slow at first: the encoder's speed says little before it has got somewhere.
    const sure = usual <= 0 ? 1 : Math.min(1, (done * 2) ** 2)
    const left = rest === undefined ? usual : rest * sure + usual * (1 - sure) + END_MS
    return countdown.tell(left).eta * 1_000_000
  }
}
