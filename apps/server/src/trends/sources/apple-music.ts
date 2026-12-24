/**
 * Apple Music "most played" chart from Apple's public marketing RSS generator
 * (rss.marketingtools.apple.com: JSON, no key, made for embedding). Song names become
 * `sound` signals; genres feed the tempo estimate when no measured BPM exists. The top 25 count
 * as trending. The rest of the 100 (same single request) carry no weight: they only tell the
 * genre of songs and artists that other lists name without one.
 */
import type { SourceItem, TrendSource } from '../types.ts'

interface AppleFeed {
  feed?: {
    results?: Array<{
      name: string
      artistName: string
      url?: string
      genres?: Array<{ name: string }>
    }>
  }
}

/** Chart places that count as trending. */
const TOP = 25

export const parseAppleMusic = (json: string): SourceItem[] => {
  const results = (JSON.parse(json) as AppleFeed).feed?.results ?? []
  return results.map((r, i) => {
    const genre = r.genres?.map((g) => g.name).find((g) => g !== 'Music')
    return {
      kind: 'sound' as const,
      title: r.name,
      weight: Math.max(0, 1 - i / Math.max(1, Math.min(TOP, results.length))),
      meta: {
        artist: r.artistName,
        ...(genre ? { genre } : {}),
        ...(r.url?.startsWith('https://music.apple.com/') ? { link: r.url } : {}),
      },
    }
  })
}

export const appleMusic: TrendSource = {
  id: 'apple-music',
  name: 'Apple Music most played',
  ttlMs: 12 * 3_600_000,
  // A new chart about once a day.
  cadence: { checkMs: 3 * 3_600_000, quietMs: 20 * 3_600_000, changesMs: 24 * 3_600_000 },
  regional: true,
  credit: { label: 'Charts from Apple Music', url: 'https://music.apple.com/' },
  disabledReason: () => undefined,
  async fetch(ctx) {
    const cc = encodeURIComponent(ctx.region.toLowerCase())
    const json = await ctx.get(
      `https://rss.marketingtools.apple.com/api/v2/${cc}/music/most-played/100/songs.json`,
      { ttlMs: 12 * 3_600_000 },
    )
    return parseAppleMusic(json)
  },
}
