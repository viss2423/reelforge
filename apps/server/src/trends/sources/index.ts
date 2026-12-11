/**
 * Every built-in trend source, in fetch order. ReelForge follows what is trending on
 * Instagram Reels, TikTok and X only; music charts stay as a signal for trending sounds.
 * Generic news and search feeds (Google Trends/News, Wikipedia most-read, Bluesky, Mastodon)
 * were dropped in Dec 2026: their topics were mostly news (deaths, politics, results).
 * YouTube, Reddit and Pinterest are kept as opt-in sources (off by default).
 */
import type { TrendSource } from '../types.ts'
import { appleMusic } from './apple-music.ts'
import { deezer } from './deezer.ts'
import { instagram } from './instagram.ts'
import { instagramRoundup } from './instagram-roundup.ts'
import { kworb } from './kworb.ts'
import { lastfm } from './lastfm.ts'
import { pinterest } from './pinterest.ts'
import { reddit } from './reddit.ts'
import { shazam } from './shazam.ts'
import { tiktokHashtags, tiktokSongs } from './tiktok.ts'
import { tiktokRoundup } from './tiktok-roundup.ts'
import { xApi, xTrends } from './x.ts'
import { youtube } from './youtube.ts'

export const ALL_SOURCES: readonly TrendSource[] = [
  // Instagram, TikTok, X.
  instagramRoundup,
  tiktokRoundup,
  instagram,
  tiktokSongs,
  tiktokHashtags,
  xApi,
  xTrends,
  // Trending sounds (music charts: sound signals only).
  kworb,
  appleMusic,
  deezer,
  lastfm,
  shazam,
  // Other platforms: opt-in.
  youtube,
  reddit,
  pinterest,
]
