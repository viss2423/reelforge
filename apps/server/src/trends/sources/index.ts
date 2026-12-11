/**
 * Every built-in trend source, in fetch order. ReelForge follows what is trending on
 * Instagram Reels, TikTok and X only; music charts stay as a signal for trending sounds.
 * Generic news and search feeds (Google Trends/News, Wikipedia most-read, Bluesky, Mastodon)
 * were dropped in Dec 2026: their topics were mostly news (deaths, politics, results).
 */
import type { TrendSource } from '../types.ts'
import { appleMusic } from './apple-music.ts'
import { deezer } from './deezer.ts'
import { instagram } from './instagram.ts'
import { instagramRoundup } from './instagram-roundup.ts'
import { kworb } from './kworb.ts'
import { lastfm } from './lastfm.ts'
import { tiktokRoundup } from './tiktok-roundup.ts'
import { xApi } from './x.ts'

export const ALL_SOURCES: readonly TrendSource[] = [
  // Instagram, TikTok, X.
  instagramRoundup,
  tiktokRoundup,
  instagram,
  xApi,
  // Trending sounds (music charts: sound signals only).
  kworb,
  appleMusic,
  deezer,
  lastfm,
]
