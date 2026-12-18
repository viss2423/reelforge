import type { LibraryTrack } from '@reelforge/core'
import type { Trends } from '@/api/schemas.ts'

const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

/** Preserve version qualifiers. Title-only matches are unreliable. */
export function chartKey(song: { title: string; artist?: string | undefined }) {
  const title = normalize(song.title)
  const artist = normalize(song.artist ?? '')
  return title && artist ? JSON.stringify([title, artist]) : undefined
}

type Sound = Pick<
  Trends['sounds'][number],
  'title' | 'artist' | 'mood' | 'genre' | 'bpm' | 'energy'
>
const tokens = (text: string) =>
  normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1)

/** Rank only files already on the host. Prefer the same beat grid (including
 * half and double time), then vary the picks across the visible chart. */
export function chartRecordings(
  sounds: readonly Sound[],
  tracks: readonly LibraryTrack[],
): Array<{ match?: LibraryTrack; similar?: LibraryTrack }> {
  const local = new Map(tracks.map((t) => [chartKey(t), t]))
  const pool = tracks
    .filter((t) => t.duration >= 5_000_000)
    .map((t) => ({ track: t, tags: new Set(tokens([t.title, ...t.genres, ...t.tags].join(' '))) }))
  const used = new Map<string, number>()
  return sounds.map((sound) => {
    const key = chartKey(sound)
    const match = key ? local.get(key) : undefined
    if (match) return { match }
    const words = tokens([sound.genre, sound.mood].join(' '))
    let similar: LibraryTrack | undefined
    let highest = -Infinity
    for (const { track, tags } of pool) {
      const ratio = track.bpm && sound.bpm ? track.bpm / sound.bpm : undefined
      const distance = ratio
        ? Math.min(
            Math.abs(1 - ratio),
            Math.abs(1 - ratio * 2) + 0.02,
            Math.abs(1 - ratio / 2) + 0.02,
          )
        : undefined
      const tempo = distance === undefined ? 0.25 : Math.max(0, 1 - distance * 4)
      const style = words.filter((w) => tags.has(w)).length / Math.max(words.length, 1)
      const energy =
        track.energy !== undefined && sound.energy !== undefined
          ? 1 - Math.abs(track.energy - sound.energy)
          : 0.5
      const score = tempo * 0.5 + style * 0.35 + energy * 0.15 - (used.get(track.id) ?? 0) * 0.45
      if (score > highest) {
        highest = score
        similar = track
      }
    }
    if (similar) used.set(similar.id, (used.get(similar.id) ?? 0) + 1)
    return { similar }
  })
}
