/**
 * Sound enrichment for "sounds like" matching. Charts give names; the music matcher wants a
 * profile: tempo, key, genre/mood tags. Only metadata is looked up — the trending song's audio
 * is never fetched.
 *
 * - GetSongBPM (`api.getsong.co/search`, free key GETSONGBPM_API_KEY): tempo and key for
 *   songs without a measured BPM. Its terms require a visible backlink to getsongbpm.com
 *   (shown in the UI credits and the README). Cached 90 days per song.
 * - Last.fm `track.getTopTags` (free key LASTFM_API_KEY): genre/mood tags. Cached 30 days.
 *
 * Both are optional; without keys sounds keep the chart's genre and the genre's typical tempo.
 */
import { lastfmTags } from './sources/lastfm.ts'
import type { SourceContext, TrendSignal } from './types.ts'

export const GETSONGBPM_CREDIT = {
  label: 'Tempo and key data by GetSongBPM',
  url: 'https://getsongbpm.com',
}

interface GsbSearch {
  search?:
    | Array<{
        title?: string
        song_title?: string
        tempo?: string | number
        key_of?: string
        artist?: { name?: string }
      }>
    | { error?: string }
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Tempo and key of the best matching result (same title; same first artist word if given). */
export const parseGetSongBpm = (
  json: string,
  want: { title: string; artist?: string | undefined },
): { bpm?: number; key?: string } => {
  const data = JSON.parse(json) as GsbSearch
  if (!Array.isArray(data.search)) return {}
  const wt = norm(want.title)
  const wa = norm(want.artist ?? '').split(' ')[0] ?? ''
  const hit = data.search.find((r) => {
    const t = norm(r.title ?? r.song_title ?? '')
    if (!t || !(t.includes(wt) || wt.includes(t))) return false
    return !wa || norm(r.artist?.name ?? '').includes(wa)
  })
  if (!hit) return {}
  const bpm = Number(hit.tempo)
  const key = hit.key_of?.replace('♯', '#').replace('♭', 'b').trim()
  return {
    ...(Number.isFinite(bpm) && bpm >= 50 && bpm <= 220 ? { bpm: Math.round(bpm * 10) / 10 } : {}),
    ...(key && /^[A-G][#b]?m?$/.test(key) ? { key } : {}),
  }
}

export const getSongBpm = async (
  ctx: Pick<SourceContext, 'get' | 'keys'>,
  song: { title: string; artist?: string | undefined },
): Promise<{ bpm?: number; key?: string }> => {
  const key = ctx.keys.getsongbpm
  if (!key) return {}
  const lookup = `song:${song.title}${song.artist ? ` artist:${song.artist}` : ''}`
  const q = `type=both&lookup=${encodeURIComponent(lookup)}`
  try {
    return parseGetSongBpm(
      await ctx.get(`https://api.getsong.co/search/?api_key=${encodeURIComponent(key)}&${q}`, {
        ttlMs: 90 * 86_400_000,
        cacheKey: `https://api.getsong.co/search/?${q}`,
      }),
      song,
    )
  } catch {
    return {}
  }
}

/**
 * Adds tempo/key/tags to the top `n` sound signals in place (sequential: polite, and the
 * lookups are cached for weeks, so a warm run makes no requests).
 */
export const enrichSounds = async (
  ctx: Pick<SourceContext, 'get' | 'keys'>,
  signals: TrendSignal[],
  n = 12,
): Promise<number> => {
  if (!ctx.keys.getsongbpm && !ctx.keys.lastfm) return 0
  let enriched = 0
  for (const s of signals.filter((x) => x.kind === 'sound').slice(0, n)) {
    const artist = s.meta?.artist
    const meta = { ...s.meta }
    if (ctx.keys.getsongbpm && (!meta.bpm || !meta.key)) {
      // oxlint-disable-next-line no-await-in-loop
      const r = await getSongBpm(ctx, { title: s.text, artist })
      if (r.bpm && !meta.bpm) meta.bpm = r.bpm
      if (r.key && !meta.key) meta.key = r.key
    }
    if (ctx.keys.lastfm && artist && !meta.tags?.length) {
      // oxlint-disable-next-line no-await-in-loop
      const tags = await lastfmTags(ctx, s.text, artist)
      if (tags.length) meta.tags = tags
    }
    if (JSON.stringify(meta) !== JSON.stringify(s.meta ?? {})) {
      s.meta = meta
      enriched++
    }
  }
  return enriched
}
