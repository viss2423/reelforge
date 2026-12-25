/**
 * The list of the media on the host as this device keeps it. The library of a year is megabytes,
 * so the host is only asked for all of it once: every list carries the cursor of the answer it
 * came from, and with that the next question is "what changed since?".
 */
import type { Asset } from '@reelforge/core'

/** The host's answer to a cursor. */
export interface AssetChanges {
  cursor: string
  changed: Asset[]
  removed: string[]
}

/** On the list itself, so that a cursor can never be newer than the list it stands for. */
const cursors = new WeakMap<readonly Asset[], string>()

export const cursorOf = (list: readonly Asset[] | undefined): string | undefined =>
  list && cursors.get(list)

export const withCursor = (list: Asset[], cursor: string | undefined): Asset[] => {
  if (cursor) cursors.set(list, cursor)
  return list
}

/**
 * Keeps the list (or a selection of it) that a screen already has when it holds the very same
 * items. Comparing the items value by value, as queries do, takes longer than everything else a
 * change of one photo does.
 */
export const sameItems = (old: unknown, next: unknown): unknown => {
  if (!Array.isArray(old) || !Array.isArray(next)) return next
  if (old.length !== next.length || !old.every((x, i) => x === next[i])) return next
  return withCursor(old as Asset[], cursorOf(next as Asset[]))
}

/**
 * `now` with what the host says changed since `asked` (the list the question was about). What
 * the event socket brought in the meantime stays: its events are in order, this answer may be
 * from before them.
 */
export const applyChanges = (
  now: Asset[],
  asked: readonly Asset[],
  { cursor, changed, removed }: AssetChanges,
): Asset[] => {
  if (!changed.length && !removed.length)
    return cursorOf(now) === cursor ? now : withCursor([...now], cursor)
  const before = new Map(asked.map((a) => [a.id, a]))
  const next = new Map(now.map((a) => [a.id, a]))
  let added = false
  for (const a of changed) {
    const mine = next.get(a.id)
    if (mine !== before.get(a.id)) continue
    added ||= !mine
    next.set(a.id, a)
  }
  for (const id of removed) next.delete(id)
  const list = [...next.values()]
  // Newest first, as the host sends them.
  if (added)
    list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return withCursor(list, cursor)
}
