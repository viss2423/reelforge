/**
 * The title of a reel of pictures, for when nobody gave one: how somebody labels an album for
 * themselves ("mostly dogs", "beach until sunset", "and then cake"). It is made from what the
 * pictures show in the order they are shown, so it is true of these and of few others; where
 * nothing like that can be said there is none, and most edits are better without.
 *
 * The language model was tried for this. Told the same facts it wrote lists ("neon, lights")
 * or slogans, took half a minute, and what got past a check for truth was no more than this.
 */
import type { PictureRead, ReelRead } from './read.ts'

/** The names worth saying, as they stand in a title; the rest of what is seen says nothing. */
const NAMES: Readonly<Record<string, string>> = {
  dog: 'dogs',
  cat: 'cats',
  horse: 'horses',
  mountains: 'mountains',
  forest: 'forest',
  waterfall: 'waterfalls',
  lake: 'lakes',
  river: 'river',
  beach: 'beach',
  sea: 'sea',
  waves: 'waves',
  snow: 'snow',
  flowers: 'flowers',
  neon: 'neon',
  fireworks: 'fireworks',
  sunset: 'sunset',
  pizza: 'pizza',
  burger: 'burgers',
  pasta: 'pasta',
  sushi: 'sushi',
  soup: 'soup',
  cake: 'cake',
  coffee: 'coffee',
  dancing: 'dancing',
  train: 'trains',
  bike: 'bikes',
}
/** Things an outing goes on to, and does not begin with. */
const LATE = new Set(['sunset', 'fireworks', 'dancing', 'snow', 'cake', 'coffee', 'neon'])
/** What a reel can be about for most of it. */
const PLACES = new Set(['beach', 'forest', 'mountains', 'sea', 'neon', 'snow', 'lake'])

const shows = (r: PictureRead, thing: string, clear: boolean): boolean =>
  clear ? r.subjects[0] === thing : r.subjects.slice(0, 2).includes(thing)

const DAY = 86_400_000
/** Until this hour a night belongs to the day before. */
const NIGHT = 5 * 3_600_000

/**
 * The date on the album, the way it is written in `locale`: "14 October", "14 – 16 October".
 * Undefined where not every picture has one, and where they are from more than a month.
 */
export function dateOf(reel: ReelRead, locale: string): string | undefined {
  const at = reel.pictures.flatMap((p) => (p.taken === undefined ? [] : [p.taken - NIGHT]))
  if (!at.length || at.length < reel.pictures.length) return undefined
  const [from, to] = [Math.min(...at), Math.max(...at)]
  const days = Math.floor(to / DAY) - Math.floor(from / DAY)
  // Half a year of somebody's photos is not an occasion.
  if (days > 31) return undefined
  const how = { day: 'numeric', month: 'long', timeZone: 'UTC' } as const
  try {
    return new Intl.DateTimeFormat(locale, how).formatRange(from, to)
  } catch {
    return undefined
  }
}

/** The one occasion that shows in nearly every picture of it. */
const ofWedding = (reads: readonly PictureRead[]): boolean => {
  const sure = reads.map((r) => r.occasions?.wedding ?? 0)
  return sure[0]! >= 0.7 && sure.filter((x) => x >= 0.5).length >= 0.8 * sure.length
}

/** What can be said about the pictures in this order; undefined: nothing worth saying. */
export function titleOf(
  reel: ReelRead,
  order: readonly string[],
  about: 'order' | 'whole',
): string | undefined {
  const reads = order.flatMap((id) => reel.pictures.find((p) => p.assetId === id)?.read ?? [])
  const n = reads.length
  if (n < 4) return undefined
  /** Where each thing is what a picture is clearly of. */
  const at = new Map<string, number[]>()
  for (const thing of Object.keys(NAMES)) {
    const found = reads.flatMap((r, i) => (shows(r, thing, true) ? [i] : []))
    if (found.length) at.set(thing, found)
  }
  const share = (thing: string): number => reads.filter((r) => shows(r, thing, false)).length / n
  const most = [...at.keys()]
    .map((thing) => ({ thing, share: share(thing) }))
    .toSorted((a, b) => b.share - a.share)[0]
  if (about === 'whole') {
    // All of them is not worth saying, half of them is not most; and it has to be true of the
    // picture it stands on.
    if (!most || most.share < 0.55 || most.share > 0.95)
      return ofWedding(reads) ? 'the wedding' : undefined
    if (!shows(reads[0]!, most.thing, true)) return undefined
    // Lamps and shop windows are taken for neon now and then: too little to call it most.
    if (most.thing === 'neon') return undefined
    const other = [...at.keys()].find((t) => t !== most.thing && /^(dog|cat)$/.test(t))
    return most.thing === 'dog' && other ? `mostly dogs, some cats` : `mostly ${NAMES[most.thing]!}`
  }
  // It ends on something: "beach until sunset", "forest, then snow".
  const late = [...at]
    .filter(([thing, where]) => LATE.has(thing) && where[0]! >= n * 0.45)
    .toSorted((a, b) => b[1].at(-1)! - a[1].at(-1)!)
  const early = [...at]
    .filter(([thing, where]) => PLACES.has(thing) && where[0]! < n * 0.35)
    .toSorted((a, b) => share(b[0]) - share(a[0]))
  for (const [last, where] of late) {
    const first = early.find(([t, seen]) => t !== last && seen.at(-1)! < where[0]!)?.[0]
    if (last === 'sunset' && first) return `${NAMES[first]!} until sunset`
    if (first) return `${NAMES[first]!}, then ${NAMES[last]!}`
  }
  const closing = late.find(([, where]) => where.length === 1)?.[0]
  if (closing === 'coffee' && at.get('coffee')![0] === n - 1) return 'coffee last'
  if (closing) return `and then ${NAMES[closing]!}`
  return undefined
}
