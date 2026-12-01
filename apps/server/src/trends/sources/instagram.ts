/**
 * Instagram Audio API (Meta Graph API, `GET /ig_audio?audio_type=music&user_id=…` without a
 * search query returns the audio trending on Reels for the account's region). Official, but
 * it needs the owner's own Business/Creator account linked to a Facebook Page and a user
 * access token (INSTAGRAM_TOKEN + INSTAGRAM_USER_ID). **Opt-in, off by default** (owner
 * decision: see README "Instagram trending audio").
 *
 * Meta's terms: the audio may only be used to publish to Instagram. We read names, artists
 * and the on-platform link only. `download_url` is never requested, stored or forwarded, and
 * the response bypasses the disk cache entirely (plain fetch, nothing written).
 */
import type { SourceItem, TrendSource } from '../types.ts'

interface IgAudio {
  data?: Array<{
    audio_id?: string
    title?: string
    display_artist?: string
    duration_in_ms?: number
    on_platform_audio_preview_link?: string
  }>
  error?: { message?: string }
}

export const parseIgAudio = (json: string): SourceItem[] => {
  const data = JSON.parse(json) as IgAudio
  if (data.error) throw new Error(`instagram: ${data.error.message ?? 'error'}`)
  const rows = (data.data ?? []).filter((a) => a.title)
  return rows.map((a, i) => ({
    kind: 'sound' as const,
    title: a.title!,
    weight: Math.round((1 - i / Math.max(1, rows.length)) * 1000) / 1000,
    meta: {
      ...(a.display_artist ? { artist: a.display_artist } : {}),
      ...(a.on_platform_audio_preview_link ? { link: a.on_platform_audio_preview_link } : {}),
    },
  }))
}

export const GRAPH = 'https://graph.facebook.com/v21.0'

export const instagram: TrendSource = {
  id: 'instagram',
  name: 'Instagram trending audio',
  ttlMs: 3 * 3_600_000,
  regional: false,
  optIn: true,
  platform: 'instagram',
  disabledReason: (ctx) =>
    ctx.keys.instagramToken && ctx.keys.instagramUserId
      ? undefined
      : 'Set INSTAGRAM_TOKEN and INSTAGRAM_USER_ID (your Business/Creator account) to enable',
  async fetch(ctx) {
    const { instagramToken: token, instagramUserId: user } = ctx.keys
    if (!token || !user) return []
    // Only the fields we show: `download_url` is deliberately not requested.
    const res = await ctx.fetch(
      `${GRAPH}/ig_audio?audio_type=music&user_id=${encodeURIComponent(user)}&fields=audio_id,title,display_artist,duration_in_ms,on_platform_audio_preview_link`,
      { headers: { authorization: `Bearer ${token}` }, signal: ctx.signal },
    )
    const text = await res.text()
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        msg = (JSON.parse(text) as IgAudio).error?.message ?? msg
      } catch {
        // not JSON
      }
      throw new Error(`instagram: ${msg}`)
    }
    return parseIgAudio(text)
  },
}
