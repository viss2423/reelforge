/**
 * Rises between two lists of one source. Most sources only give an order; comparing it with
 * the list before shows what is climbing the moment a new one arrives, instead of a day later
 * when the hourly history has built up.
 */
import { itemKey } from './snapshots.ts'
import type { SourceItem } from './types.ts'

const keyOf = (i: SourceItem): string => `${i.kind}:${itemKey(i)}`

/** The list without what this module adds. */
const raw = (list: readonly SourceItem[]): string =>
  JSON.stringify(list, (key, value: unknown) => (key === 'moved' ? undefined : value))

/** Whether a source has nothing new to say. */
export const sameList = (a: readonly SourceItem[], b: readonly SourceItem[]): boolean =>
  raw(a) === raw(b)

/** Rank of each item within its kind, and how many each kind has. */
const ranks = (list: readonly SourceItem[]) => {
  const n = new Map<string, number>()
  const at = new Map<string, number>()
  for (const i of list) {
    const rank = (n.get(i.kind) ?? 0) + 1
    n.set(i.kind, rank)
    if (!at.has(keyOf(i))) at.set(keyOf(i), rank)
  }
  return { n, at }
}

/**
 * Places gained per item within its kind. One that was not on the list before entered from
 * below its end, so entering at the top is a big climb and entering last is a small one.
 */
export function withMoves(
  items: readonly SourceItem[],
  before: readonly SourceItem[],
): SourceItem[] {
  if (!before.length) return [...items]
  const was = ranks(before)
  const is = ranks(items)
  return items.map((i) => {
    // A kind the source did not list before says nothing about its items.
    if (!was.n.get(i.kind)) return i
    const from = was.at.get(keyOf(i)) ?? Math.max(was.n.get(i.kind)!, is.n.get(i.kind)!) + 1
    return { ...i, moved: from - is.at.get(keyOf(i))! }
  })
}
