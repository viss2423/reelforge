/**
 * Every built-in trend source, in fetch order. ReelForge follows what is trending on
 * Instagram Reels, TikTok and X only; music charts stay as a signal for trending sounds.
 * Generic news and search feeds (Google Trends/News, Wikipedia most-read, Bluesky, Mastodon)
 * were dropped in Dec 2026: their topics were mostly news (deaths, politics, results).
 *
 * SocialPilot's roundups (instagram-roundup.ts, tiktok-roundup.ts) were retired in Dec 2026:
 * its terms of use, §3(d), forbid robots and data extraction. X has no list that may be read
 * without its paid API, so nothing speaks for X unless the owner adds a key.
 */
import type { TrendSource } from '../types.ts'
import { appleMusic } from './apple-music.ts'
import { deezer } from './deezer.ts'
import { instagram } from './instagram.ts'
import { kworb } from './kworb.ts'
import { lastfm } from './lastfm.ts'
import { newengenInstagram, newengenTiktok } from './newengen.ts'
import { xApi } from './x.ts'

export const ALL_SOURCES: readonly TrendSource[] = [
  // Instagram, TikTok, X.
  newengenInstagram,
  newengenTiktok,
  instagram,
  xApi,
  // Trending sounds (music charts: sound signals only).
  kworb,
  appleMusic,
  deezer,
  lastfm,
]
