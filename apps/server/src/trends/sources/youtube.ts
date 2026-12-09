/**
 * YouTube Data API v3 "most popular" chart per region, plus the Music category
 * (`videoCategoryId=10`) whose titles ("Artist - Song (Official Video)") become trending
 * sounds. Needs a free API key (YOUTUBE_API_KEY); each call costs 1 of the 10 000 daily
 * quota units and we make two per region every 6 h. Titles, tags and descriptions carry
 * hashtags and edit formats. Disabled without a key. YouTube's policies ask that stored API
 * data is refreshed or deleted within 30 days: snapshots are pruned after 30 days.
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { OTHER_PLATFORM_TERMS } from './platforms.ts'

interface YtList {
  items?: Array<{
    id?: string
    snippet?: { title?: string; description?: string; tags?: string[]; channelTitle?: string }
    statistics?: { viewCount?: string }
  }>
}

export const parseYoutube = (json: string): SourceItem[] => {
  const items = ((JSON.parse(json) as YtList).items ?? []).filter((v) => v.snippet?.title)
  return items.map((v, i) => ({
    kind: 'video' as const,
    title: v.snippet!.title!,
    text: (v.snippet!.description ?? '').slice(0, 400),
    weight: 1 - i / Math.max(1, items.length),
    meta: { tags: (v.snippet!.tags ?? []).slice(0, 15) },
    ...(v.statistics?.viewCount ? { value: Number(v.statistics.viewCount) } : {}),
  }))
}

/** Noise around a music video title: "(Official Video)", "[Lyrics]", "| 4K"… */
const VIDEO_NOISE =
  /\s*[([][^)\]]*(official|video|audio|lyric|visuali[sz]er|music|live|mv|4k|hd)[^)\]]*[)\]]\s*|\s*\|.*$/gi

/** Charts of charts, mixes and playlists are not one song. */
const COMPILATION =
  /\b(top \d+|megamix|compilation|playlist|mashup|full album|hits of|best songs)\b/i

/** "Artist - Song (Official Video)" → { artist, title }; undefined when not a song title. */
export const songFromVideoTitle = (
  title: string,
  channel?: string,
): { title: string; artist: string } | undefined => {
  if (COMPILATION.test(title)) return undefined
  const clean = title.replace(VIDEO_NOISE, ' ').replace(/\s+/g, ' ').trim()
  const m = /^(.{1,80}?)\s+[-–—]\s+(.{1,100})$/.exec(clean)
  if (m) return { artist: m[1]!.trim(), title: m[2]!.replace(/["“”]/g, '').trim() }
  const artist = channel?.replace(/\s*(- topic|vevo|official)$/i, '').trim()
  return artist && clean.length <= 80 ? { artist, title: clean } : undefined
}

export const parseYoutubeMusic = (json: string): SourceItem[] => {
  const items = ((JSON.parse(json) as YtList).items ?? []).flatMap((v) => {
    const song = v.snippet?.title
      ? songFromVideoTitle(v.snippet.title, v.snippet.channelTitle)
      : undefined
    return song ? [{ song, id: v.id, views: v.statistics?.viewCount }] : []
  })
  return items.map((x, i) => ({
    kind: 'sound' as const,
    title: x.song.title,
    weight: 1 - i / Math.max(1, items.length),
    meta: {
      artist: x.song.artist,
      ...(x.id ? { link: `https://www.youtube.com/watch?v=${encodeURIComponent(x.id)}` } : {}),
    },
    ...(x.views ? { value: Number(x.views) } : {}),
  }))
}

export const youtube: TrendSource = {
  id: 'youtube',
  optIn: true,
  terms: OTHER_PLATFORM_TERMS,
  name: 'YouTube most popular',
  ttlMs: 6 * 3_600_000,
  regional: true,
  platform: 'youtube',
  credit: { label: 'Data from YouTube', url: 'https://www.youtube.com/' },
  disabledReason: (ctx) => (ctx.keys.youtube ? undefined : 'Set YOUTUBE_API_KEY (free) to enable'),
  async fetch(ctx) {
    const key = ctx.keys.youtube
    if (!key) return []
    const region = encodeURIComponent(ctx.region.toUpperCase())
    const base = `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&chart=mostPopular&maxResults=50&regionCode=${region}`
    const json = await ctx.get(`${base}&key=${encodeURIComponent(key)}`, {
      ttlMs: 6 * 3_600_000,
      cacheKey: base,
    })
    const music = `${base}&videoCategoryId=10`
    let songs: SourceItem[] = []
    try {
      songs = parseYoutubeMusic(
        await ctx.get(`${music}&key=${encodeURIComponent(key)}`, {
          ttlMs: 6 * 3_600_000,
          cacheKey: music,
        }),
      )
    } catch {
      // The music chart is a bonus; the main chart still counts.
    }
    return [...parseYoutube(json), ...songs.slice(0, 25)]
  },
}
