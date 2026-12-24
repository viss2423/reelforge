/**
 * Which social platform each source speaks for. Extraction tags signals with the platforms
 * of the sources that reported them, so Trending can say "Trending on TikTok" or "Rising on
 * Instagram". Sources set the same value on `TrendSource.platform` (a test keeps the two in
 * step); this table lets the pure extractor work from source ids alone.
 */
import type { Platform } from '../types.ts'

/** Terms note of the sources that are not Instagram, TikTok or X (opt-in, off by default). */
export const OTHER_PLATFORM_TERMS =
  'Off by default: ReelForge follows Instagram, TikTok and X. Switch it on to add this platform’s trends.'

export const SOURCE_PLATFORM: Readonly<Record<string, Platform>> = {
  'newengen-tiktok-roundup': 'tiktok',
  'newengen-instagram-roundup': 'instagram',
  'tiktok-roundup': 'tiktok',
  'tiktok-songs': 'tiktok',
  'tiktok-hashtags': 'tiktok',
  instagram: 'instagram',
  'instagram-roundup': 'instagram',
  'x-trends': 'x',
  'x-api': 'x',
  youtube: 'youtube',
}

/** Badge order when several platforms report one item (short-form video first). */
export const PLATFORM_ORDER: readonly Platform[] = ['tiktok', 'instagram', 'x', 'youtube']

/** Platforms of a set of source ids, in badge order. */
export const platformsOf = (sources: Iterable<string>): Platform[] => {
  const set = new Set<Platform>()
  for (const s of sources) {
    const p = SOURCE_PLATFORM[s]
    if (p) set.add(p)
  }
  return PLATFORM_ORDER.filter((p) => set.has(p))
}
