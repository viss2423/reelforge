/**
 * kworb.net Spotify daily chart per country (`/spotify/country/<cc>_daily.html`). The only
 * free per-country source of *sound velocity*: position change, days on chart and daily
 * streams with their change. kworb's robots.txt is `Allow: /` and its FAQ says "feel free to
 * use the data"; the numbers are Spotify's. We fetch one page per country and day (plus a few
 * conditional requests around the hour it changes), show only
 * names and ranks, credit kworb, and parse defensively (a layout change yields 0 items, not
 * garbage).
 */
import type { SourceItem, TrendSource } from '../types.ts'
import { decodeXml } from './xml.ts'

const num = (s: string | undefined): number | undefined => {
  if (s === undefined) return undefined
  const t = s.replace(/<[^>]+>/g, '').trim()
  if (!/^[+-]?[\d,]+$/.test(t)) return undefined
  return Number(t.replaceAll(',', ''))
}

/** "+2" → 2, "-3" → -3, "=" → 0, "NEW" / "RE" → undefined (no previous position). */
const climbOf = (s: string | undefined): number | undefined => {
  const t = (s ?? '').replace(/<[^>]+>/g, '').trim()
  if (t === '=') return 0
  return /^[+-]\d+$/.test(t) ? Number(t) : undefined
}

export const parseKworb = (html: string, limit = 60): SourceItem[] => {
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? ''
  const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1] ?? '')
  // Whitespace-tolerant: reformatted markup (attributes or text on their own lines) parses.
  const text = (s: string | undefined): string => decodeXml(s ?? '').replace(/\s+/g, ' ')
  const out: Array<SourceItem & { pos: number }> = []
  for (const row of rows) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1] ?? '')
    // Pos, P+, Artist - Title, Days, Pk, (xN), Streams, Streams+, 7Day, 7Day+, Total
    if (cells.length < 8) continue
    const pos = num(cells[0])
    const links = [...(cells[2] ?? '').matchAll(/<a\s+href="([^"]*)"\s*>([\s\S]*?)<\/a\s*>/g)]
    const track = links.find((l) => (l[1] ?? '').includes('/track/'))
    const artists = links.filter((l) => (l[1] ?? '').includes('/artist/')).map((l) => text(l[2]))
    if (!pos || !track || !artists.length) continue
    const streams = num(cells[6])
    const delta = num(cells[7])
    const id = /track\/([A-Za-z0-9]{10,30})\.html/.exec(track[1] ?? '')?.[1]
    const prev = streams !== undefined && delta !== undefined ? streams - delta : undefined
    const climb = climbOf(cells[1])
    out.push({
      pos,
      kind: 'sound',
      title: text(track[2]),
      weight: 0,
      meta: {
        artist: artists.join(', '),
        ...(id ? { link: `https://open.spotify.com/track/${id}` } : {}),
      },
      ...(streams !== undefined ? { value: streams } : {}),
      ...(prev && delta !== undefined && prev > 0
        ? { growth: Math.round((delta / prev) * 1000) / 1000 }
        : {}),
      ...(climb !== undefined ? { climb } : {}),
    })
    if (out.length >= limit) break
  }
  return out.map(({ pos: _pos, ...item }, i) => ({
    ...item,
    weight: Math.round((1 - i / Math.max(1, out.length)) * 1000) / 1000,
  }))
}

export const kworb: TrendSource = {
  id: 'kworb',
  name: 'Spotify daily chart (kworb)',
  ttlMs: 24 * 3_600_000,
  // A new chart once a day, at an hour that moves; the page answers conditional requests.
  cadence: { checkMs: 2 * 3_600_000, quietMs: 20 * 3_600_000, changesMs: 24 * 3_600_000 },
  regional: true,
  credit: { label: 'Spotify chart data via kworb.net', url: 'https://kworb.net/' },
  disabledReason: () => undefined,
  supports: (region) => /^[A-Z]{2}$/.test(region),
  async fetch(ctx) {
    const cc = encodeURIComponent(ctx.region.toLowerCase())
    const html = await ctx.get(`https://kworb.net/spotify/country/${cc}_daily.html`, {
      ttlMs: 24 * 3_600_000,
      headers: { accept: 'text/html' },
    })
    return parseKworb(html)
  },
}
