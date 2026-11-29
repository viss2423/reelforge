/**
 * Last.fm (`ws.audioscrobbler.com/2.0`, free API key LASTFM_API_KEY): the country's top
 * tracks of the week (`geo.getTopTracks&country=Ireland`) as a slower regional confirmation,
 * and `track.getTopTags` ("dance", "chill", "sad"…) for the music matcher (see enrich.ts).
 * Terms: free for non-commercial use, credit Last.fm, honour HTTP caching (we fetch once a
 * day per country; tags are cached 30 days). A hosted/paid edition needs an agreement.
 */
import type { SourceContext, SourceItem, TrendSource } from '../types.ts'
import { countryName } from './regions.ts'

const API = 'https://ws.audioscrobbler.com/2.0/'

interface GeoTop {
  tracks?: {
    track?: Array<{
      name?: string
      listeners?: string
      url?: string
      artist?: { name?: string }
    }>
  }
  error?: number
  message?: string
}

export const parseLastfmGeo = (json: string): SourceItem[] => {
  const data = JSON.parse(json) as GeoTop
  if (data.error) throw new Error(`last.fm error ${data.error}: ${data.message ?? ''}`)
  const tracks = (data.tracks?.track ?? []).filter((t) => t.name && t.artist?.name)
  return tracks.map((t, i) => ({
    kind: 'sound' as const,
    title: t.name!,
    weight: Math.round((1 - i / Math.max(1, tracks.length)) * 1000) / 1000,
    meta: { artist: t.artist!.name!, ...(t.url ? { link: t.url } : {}) },
    ...(t.listeners && Number(t.listeners) > 0 ? { value: Number(t.listeners) } : {}),
  }))
}

const JUNK_TAG = /seen live|favou?rite|spotify|^\d{4}s?$|^my |loved? (it|this)/i

/** Tag names Last.fm users gave a track (most used first), minus junk like "seen live". */
export const parseLastfmTags = (json: string, limit = 6): string[] => {
  const data = JSON.parse(json) as {
    toptags?: { tag?: Array<{ name?: string; count?: number }> }
  }
  return (data.toptags?.tag ?? [])
    .filter((t) => t.name && (t.count ?? 0) >= 5 && !JUNK_TAG.test(t.name))
    .slice(0, limit)
    .map((t) => t.name!.toLowerCase())
}

/** Genre/mood tags of one track (cached 30 days; never throws). */
export const lastfmTags = async (
  ctx: Pick<SourceContext, 'get' | 'keys'>,
  title: string,
  artist: string,
): Promise<string[]> => {
  const key = ctx.keys.lastfm
  if (!key) return []
  const q = `method=track.gettoptags&artist=${encodeURIComponent(artist)}&track=${encodeURIComponent(title)}&autocorrect=1&format=json`
  try {
    return parseLastfmTags(
      await ctx.get(`${API}?${q}&api_key=${encodeURIComponent(key)}`, {
        ttlMs: 30 * 86_400_000,
        cacheKey: `${API}?${q}`,
      }),
    )
  } catch {
    return []
  }
}

export const lastfm: TrendSource = {
  id: 'lastfm',
  name: 'Last.fm top tracks',
  ttlMs: 24 * 3_600_000,
  regional: true,
  credit: { label: 'Powered by Last.fm', url: 'https://www.last.fm/' },
  disabledReason: (ctx) => (ctx.keys.lastfm ? undefined : 'Set LASTFM_API_KEY (free) to enable'),
  supports: (region) => countryName(region) !== undefined,
  async fetch(ctx) {
    const key = ctx.keys.lastfm
    const country = countryName(ctx.region)
    if (!key || !country) return []
    const q = `method=geo.gettoptracks&country=${encodeURIComponent(country)}&limit=50&format=json`
    const json = await ctx.get(`${API}?${q}&api_key=${encodeURIComponent(key)}`, {
      ttlMs: 24 * 3_600_000,
      cacheKey: `${API}?${q}`,
    })
    return parseLastfmGeo(json)
  },
}
