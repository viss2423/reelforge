/** Every built-in trend source, in fetch order. */
import type { TrendSource } from '../types.ts'
import { appleMusic } from './apple-music.ts'
import { bluesky } from './bluesky.ts'
import { deezer } from './deezer.ts'
import { googleNews } from './google-news.ts'
import { googleTrends } from './google-trends.ts'
import { instagram } from './instagram.ts'
import { instagramRoundup } from './instagram-roundup.ts'
import { kworb } from './kworb.ts'
import { lastfm } from './lastfm.ts'
import { mastodon } from './mastodon.ts'
import { pinterest } from './pinterest.ts'
import { reddit } from './reddit.ts'
import { shazam } from './shazam.ts'
import { tiktokHashtags, tiktokSongs } from './tiktok.ts'
import { wikipedia } from './wikipedia.ts'
import { xApi, xTrends } from './x.ts'
import { youtube } from './youtube.ts'

export const ALL_SOURCES: readonly TrendSource[] = [
  googleTrends,
  wikipedia,
  googleNews,
  kworb,
  appleMusic,
  lastfm,
  deezer,
  youtube,
  bluesky,
  mastodon,
  pinterest,
  reddit,
  instagramRoundup,
  instagram,
  tiktokSongs,
  tiktokHashtags,
  shazam,
  xTrends,
  xApi,
]
