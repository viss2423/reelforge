/**
 * Shazam Top 200 per country: what people are identifying right now, which leads the
 * streaming charts by days and catches songs breaking out of TikTok and Reels. Shazam has
 * no public API; its chart pages offer a CSV download
 * (`/services/charts/csv/top-200/<country>`, allowed by robots.txt) with rank, artist and
 * title, and that is all we read.
 *
 * Terms: shazam.com falls under Apple's website terms, which bar robots and page scraping.
 * **Opt-in, off by default**; when on, one CSV per country a day.
 */
import type { SourceItem, TrendSource } from '../types.ts'

/** ISO country → Shazam chart slug. */
const SLUGS: Record<string, string> = {
  IE: 'ireland',
  GB: 'united-kingdom',
  US: 'united-states',
  CA: 'canada',
  AU: 'australia',
  NZ: 'new-zealand',
  DE: 'germany',
  FR: 'france',
  ES: 'spain',
  IT: 'italy',
  NL: 'netherlands',
  IN: 'india',
  ZA: 'south-africa',
  NG: 'nigeria',
  BR: 'brazil',
  MX: 'mexico',
}

/** One CSV line → fields (RFC 4180 quotes, "" escapes). */
const csvLine = (line: string): string[] => {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out.map((s) => s.trim())
}

export const parseShazamCsv = (csv: string, limit = 50): SourceItem[] => {
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/)
  const header = lines.findIndex((l) => /^rank\s*,/i.test(l.trim()))
  if (header < 0) return []
  const cols = csvLine(lines[header]!).map((c) => c.toLowerCase())
  const ri = cols.indexOf('rank')
  const ai = cols.indexOf('artist')
  const ti = cols.indexOf('title')
  if (ri < 0 || ai < 0 || ti < 0) return []
  const rows: Array<{ rank: number; artist: string; title: string }> = []
  for (const line of lines.slice(header + 1)) {
    if (!line.trim()) continue
    const f = csvLine(line)
    const rank = Number(f[ri])
    if (!Number.isInteger(rank) || rank < 1 || !f[ti]) continue
    rows.push({ rank, artist: f[ai] ?? '', title: f[ti]! })
    if (rows.length >= limit) break
  }
  return rows.map((r, i) => ({
    kind: 'sound' as const,
    title: r.title,
    weight: Math.round((1 - i / Math.max(1, rows.length)) * 1000) / 1000,
    ...(r.artist ? { meta: { artist: r.artist } } : {}),
  }))
}

export const shazam: TrendSource = {
  id: 'shazam',
  name: 'Shazam Top 200',
  ttlMs: 24 * 3_600_000,
  regional: true,
  optIn: true,
  terms:
    'Off by default: shazam.com is covered by Apple’s website terms, which bar automated access. When on, ReelForge downloads the public chart CSV once a day per country.',
  credit: { label: 'Chart data from Shazam', url: 'https://www.shazam.com/charts' },
  disabledReason: () => undefined,
  supports: (region) => region.toUpperCase() in SLUGS,
  async fetch(ctx) {
    const slug = SLUGS[ctx.region.toUpperCase()]
    if (!slug) return []
    const csv = await ctx.get(`https://www.shazam.com/services/charts/csv/top-200/${slug}`, {
      ttlMs: 24 * 3_600_000,
      headers: { accept: 'text/csv' },
    })
    return parseShazamCsv(csv)
  },
}
