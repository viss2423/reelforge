/**
 * Talking footage in a reel: a shot lasts as long as what is said in it. The music is only a bed
 * there, so the cuts do not go looking for its beat; the length asked for is met with what
 * nobody hears: which sentences are in, the pauses between them, how long the silent shots
 * stay, and a pace a few percent off the recorded one.
 */
import type { Asset, MediaClip, Project, Us, Word } from '../schema.ts'
import { normalizeMainTrack } from './main.ts'
import { mainTrack, minClipDuration } from './project.ts'

const SENTENCE_END = /[.!?。！？…]["')\]]?$/
const CLAUSE_END = /[,;:，、]$/
/** A pause this long ends a sentence, punctuation or not. */
const PAUSE: Us = 700_000
/** Longer than this it may also end at a comma. */
const LONG: Us = 12_000_000
/** Room left around the words. */
const BEFORE: Us = 80_000
const AFTER: Us = 150_000
/** A cut this far into a word or less has not lost any of it. */
const SLACK: Us = 60_000
/** Most of a pause that is kept to fill a reel. */
const BREATH: Us = 450_000
/** How far from the recorded pace nobody notices. */
const SLOWEST = 0.95
const FASTEST = 1.06

interface Said {
  start: Us
  end: Us
}

/** Where each sentence begins and ends, without the pauses. Pure. */
export function sentenceSpans(words: readonly Word[]): Said[] {
  const sorted = words.filter((w) => w.text.trim()).toSorted((a, b) => a.start - b.start)
  const runs: Word[][] = []
  sorted.forEach((w, i) => {
    const before = sorted[i - 1]
    const ended = !before || SENTENCE_END.test(before.text.trim()) || w.start - before.end > PAUSE
    if (ended) runs.push([w])
    else runs.at(-1)!.push(w)
  })
  return runs.flatMap(shorter).map((r) => ({ start: r[0]!.start, end: r.at(-1)!.end }))
}

/** Somebody who never stops is cut where the pause is longest, best after a comma. */
function shorter(run: Word[]): Word[][] {
  if (run.length < 8 || run.at(-1)!.end - run[0]!.start <= LONG) return [run]
  let at = 0
  let best = -1
  for (let i = 3; i <= run.length - 3; i++) {
    const middle = 1 - Math.abs((2 * i) / run.length - 1)
    const comma = CLAUSE_END.test(run[i - 1]!.text.trim()) ? 400_000 : 0
    const value = (run[i]!.start - run[i - 1]!.end + comma + 20_000) * (0.4 + middle)
    if (value > best) [at, best] = [i, value]
  }
  return [...shorter(run.slice(0, at)), ...shorter(run.slice(at))]
}

/** A sentence left hanging is heard out when no more than this is missing. */
const HEAR_OUT: Us = 6_000_000

/**
 * [a, b) without the ends of sentences it does not have whole, inside [lo, hi]; undefined:
 * nobody talks. Where only part of one sentence is in it, that is heard to its end: its
 * beginning was left out by somebody who listened.
 */
const whole = (
  spans: readonly Said[],
  words: readonly Word[],
  a: Us,
  b: Us,
  lo: Us,
  hi: Us,
): Said | undefined => {
  const heard = spans.filter((s) => s.end > a + SLACK && s.start < b - SLACK)
  if (!heard.length) return undefined
  const inside = heard.filter((s) => s.start >= a - SLACK && s.end <= b + SLACK)
  if (inside.length)
    return {
      start: Math.max(lo, a, inside[0]!.start - AFTER),
      end: Math.min(hi, inside.at(-1)!.end + AFTER),
    }
  const most = heard.reduce((x, y) =>
    Math.min(y.end, b) - Math.max(y.start, a) > Math.min(x.end, b) - Math.max(x.start, a) ? y : x,
  )
  const end = Math.min(hi, most.end + AFTER)
  const start = Math.max(lo, a, most.start - BEFORE)
  const heardOut = end - b <= HEAR_OUT
  if (heardOut && most.end <= hi) return { start, end }
  // Too much of it is missing, or another shot has the rest: then at least the last word is whole.
  const last = heardOut ? hi : b
  const word = words.reduce((t, w) => (w.end <= last && w.end > t ? w.end : t), 0)
  return { start, end: word > start ? word : last }
}

/**
 * Puts the talking clips of the main track on whole sentences and brings the reel as near to
 * `target` as that allows; true when it did anything. `worth` ranks clips when there is too much.
 */
export function sayWhole(
  p: Project,
  transcripts: Readonly<Record<string, readonly Word[]>>,
  assets: Readonly<Record<string, Asset>>,
  target?: Us,
  worth: (c: MediaClip) => number = () => 0.5,
): boolean {
  const main = mainTrack(p)
  const min = minClipDuration(p.settings.fps)
  const spansOf = new Map(
    Object.entries(transcripts).map(([id, words]) => [id, sentenceSpans(words)]),
  )
  const talking = new Map<MediaClip, Said[]>()
  const source = (c: MediaClip): Said => ({
    start: c.type === 'video' ? c.in : 0,
    end: (c.type === 'video' ? c.in : 0) + Math.round(c.duration * c.speed),
  })
  const clips = (): MediaClip[] =>
    main.clips.filter((c): c is MediaClip => c.type === 'video' || c.type === 'image')
  for (const c of clips()) {
    const spans = spansOf.get(c.assetId)
    if (c.type !== 'video' || !spans?.length || c.speedRamp.length || c.reverse) continue
    const now = source(c)
    const others = clips()
      .filter((o) => o !== c && o.assetId === c.assetId)
      .map(source)
    // What another shot already says is not said twice.
    const lo = Math.max(0, ...others.filter((o) => o.start <= now.start).map((o) => o.end))
    const hi = Math.min(
      assets[c.assetId]?.duration ?? now.end,
      ...others.filter((o) => o.start > now.start).map((o) => o.start),
    )
    const to = whole(spans, transcripts[c.assetId]!, now.start, now.end, lo, hi)
    if (!to || to.end - to.start < min) continue
    c.in = Math.round(to.start)
    c.duration = Math.round((to.end - to.start) / c.speed)
    talking.set(c, spans)
  }
  if (!talking.size) return false
  const total = (): Us => clips().reduce((n, c) => n + c.duration, 0)
  if (target) {
    fitSilent(
      clips().filter((c) => !talking.has(c)),
      target - total(),
      min,
      assets,
    )
    // Too much is said: the least of it goes, never the opening or all there is of a recording.
    while (total() > target * FASTEST) {
      const spare = clips().filter(
        (c, i, all) => i > 0 && all.filter((o) => o.assetId === c.assetId).length > 1,
      )
      if (!spare.length) break
      const least = spare.reduce((a, b) => (worth(b) < worth(a) ? b : a))
      main.clips = main.clips.filter((c) => c !== least)
      talking.delete(least)
    }
    const said = [...talking.keys()]
    const silent = total() - said.reduce((n, c) => n + c.duration, 0)
    const k = Math.min(
      FASTEST,
      Math.max(SLOWEST, (total() - silent) / Math.max(1, target - silent)),
    )
    if (Math.abs(k - 1) > 0.002)
      for (const c of said) {
        const length = c.duration * c.speed
        c.speed = Math.round(c.speed * k * 10_000) / 10_000
        c.duration = Math.round(length / c.speed)
      }
    breathe(talking, target - total(), source, assets)
  }
  normalizeMainTrack(p)
  return true
}

/** Silent shots give or take what is missing, as long as they stay shots. */
function fitSilent(
  clips: readonly MediaClip[],
  missing: Us,
  min: Us,
  assets: Readonly<Record<string, Asset>>,
): void {
  const sum = clips.reduce((n, c) => n + c.duration, 0)
  if (!sum) return
  const k = Math.max(0.5, Math.min(1.8, (sum + missing) / sum))
  for (const c of clips) {
    const all = c.type === 'video' ? assets[c.assetId]?.duration : undefined
    const most = c.type === 'video' && all !== undefined ? (all - c.in) / c.speed : Infinity
    c.duration = Math.round(Math.max(min, Math.min(most, c.duration * k)))
  }
}

/** The pauses after the sentences fill what is left. */
function breathe(
  talking: ReadonlyMap<MediaClip, readonly Said[]>,
  missing: Us,
  source: (c: MediaClip) => Said,
  assets: Readonly<Record<string, Asset>>,
): void {
  let left = missing
  const clips = [...talking.keys()]
  for (const [i, c] of clips.entries()) {
    if (left <= 0) return
    const { end } = source(c)
    const next = talking.get(c)!.find((s) => s.start >= end - SLACK)?.start
    const until = Math.min(
      assets[c.assetId]?.duration ?? end,
      next === undefined ? Infinity : next - SLACK,
      end + BREATH,
    )
    const add = Math.min(Math.ceil(left / (clips.length - i)), (until - end) / c.speed)
    if (add <= 0) continue
    c.duration += Math.floor(add)
    left -= Math.floor(add)
  }
}
