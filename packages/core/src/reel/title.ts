/**
 * The title of a reel of pictures, for when nobody gave one: what one writes on the album, and
 * only what the pictures do not show anyway. That there are cats in them everybody sees.
 */
import type { ReelRead } from './read.ts'

const DAY = 86_400_000
/** Until this hour a night belongs to the day before. */
const NIGHT = 5 * 3_600_000

/**
 * The days on the album, the way they are written in `locale`: "14 – 16 October". Undefined where
 * not every picture has a date, and where they are from more than a month or from one day: a single
 * date tells nothing, and with it every reel of the day would begin with the same words.
 */
export function dateOf(reel: ReelRead, locale: string): string | undefined {
  const at = reel.pictures.flatMap((p) => (p.taken === undefined ? [] : [p.taken - NIGHT]))
  if (!at.length || at.length < reel.pictures.length) return undefined
  const [from, to] = [Math.min(...at), Math.max(...at)]
  const days = Math.floor(to / DAY) - Math.floor(from / DAY)
  // Half a year of somebody's photos is not an occasion.
  if (days < 1 || days > 31) return undefined
  const how = { day: 'numeric', month: 'long', timeZone: 'UTC' } as const
  try {
    return new Intl.DateTimeFormat(locale, how).formatRange(from, to)
  } catch {
    return undefined
  }
}

/**
 * What can be said about the pictures in this order that they do not say themselves: the occasion,
 * where nearly every one shows it and the first one too.
 */
export function titleOf(reel: ReelRead, order: readonly string[]): string | undefined {
  const sure = order.map(
    (id) => reel.pictures.find((p) => p.assetId === id)?.read.occasions?.wedding ?? 0,
  )
  const seen = sure.filter((x) => x >= 0.5).length
  return sure.length >= 4 && sure[0]! >= 0.7 && seen >= 0.8 * sure.length
    ? 'the wedding'
    : undefined
}
