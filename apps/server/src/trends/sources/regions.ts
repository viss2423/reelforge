/**
 * Region helpers: `TRENDS_REGIONS` (ISO 3166-1 alpha-2 codes with weights) and the code each
 * source wants for a country (Last.fm takes English country names, Pinterest groups GB+IE…).
 */

export interface RegionWeight {
  code: string
  weight: number
}

/** The owner is in Ireland: Irish feeds are short and dominated by UK/US content. */
export const DEFAULT_REGIONS: readonly RegionWeight[] = [
  { code: 'IE', weight: 0.5 },
  { code: 'GB', weight: 0.3 },
  { code: 'US', weight: 0.2 },
]

const HOME: Readonly<Record<string, string>> = {
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Australia/Sydney': 'AU',
  'Australia/Melbourne': 'AU',
  'America/Toronto': 'CA',
  'Europe/Berlin': 'DE',
  'Europe/Paris': 'FR',
  'Europe/Madrid': 'ES',
  'Europe/Rome': 'IT',
  'America/Sao_Paulo': 'BR',
  'America/Mexico_City': 'MX',
}

/** The usual regions, with the country the computer's clock is set to on top. */
export const regionsFor = (timeZone: string): RegionWeight[] => {
  const home = HOME[timeZone]
  if (!home) return DEFAULT_REGIONS.map((r) => ({ ...r }))
  return [
    { code: home, weight: 0.4 },
    ...DEFAULT_REGIONS.map((r) => ({ code: r.code, weight: Math.round(r.weight * 60) / 100 })),
  ]
}

/**
 * Parses `IE,GB,US` or `IE:0.5,GB:0.3,US:0.2` (weights are normalised to sum to 1). A plain
 * list gets descending weights (the first region matters most). Throws on junk.
 */
export const parseRegions = (raw: string | undefined): RegionWeight[] => {
  if (!raw?.trim()) return DEFAULT_REGIONS.map((r) => ({ ...r }))
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  const out: RegionWeight[] = []
  for (const [i, p] of parts.entries()) {
    const [code = '', w] = p.split(':')
    const cc = code.trim().toUpperCase()
    if (!/^[A-Z]{2}$/.test(cc)) throw new Error(`invalid TRENDS_REGIONS entry: ${p}`)
    if (out.some((r) => r.code === cc)) continue
    const weight = w === undefined ? parts.length - i : Number(w)
    if (!Number.isFinite(weight) || weight <= 0) throw new Error(`invalid region weight: ${p}`)
    out.push({ code: cc, weight })
  }
  if (!out.length) return DEFAULT_REGIONS.map((r) => ({ ...r }))
  // The default trio keeps its tuned weights when listed without weights.
  if (!raw.includes(':') && out.map((r) => r.code).join(',') === 'IE,GB,US')
    return DEFAULT_REGIONS.map((r) => ({ ...r }))
  const sum = out.reduce((n, r) => n + r.weight, 0)
  return out.map((r) => ({ code: r.code, weight: Math.round((r.weight / sum) * 1000) / 1000 }))
}

/** English country names (Last.fm `geo.*` wants ISO 3166-1 names). */
const COUNTRY_NAMES: Record<string, string> = {
  IE: 'Ireland',
  GB: 'United Kingdom',
  US: 'United States',
  CA: 'Canada',
  AU: 'Australia',
  NZ: 'New Zealand',
  DE: 'Germany',
  FR: 'France',
  ES: 'Spain',
  IT: 'Italy',
  NL: 'Netherlands',
  BE: 'Belgium',
  SE: 'Sweden',
  NO: 'Norway',
  DK: 'Denmark',
  FI: 'Finland',
  PL: 'Poland',
  PT: 'Portugal',
  AT: 'Austria',
  CH: 'Switzerland',
  BR: 'Brazil',
  MX: 'Mexico',
  AR: 'Argentina',
  IN: 'India',
  JP: 'Japan',
  KR: 'Korea, Republic of',
  ZA: 'South Africa',
  NG: 'Nigeria',
}

export const countryName = (code: string): string | undefined => COUNTRY_NAMES[code.toUpperCase()]

/** Pinterest Trends region groups (`GB+IE`, …) for a country, or undefined when unsupported. */
const PINTEREST: Record<string, string> = {
  US: 'US',
  CA: 'CA',
  GB: 'GB+IE',
  IE: 'GB+IE',
  DE: 'DE',
  AT: 'DE',
  CH: 'DE',
  FR: 'FR',
  ES: 'ES',
  IT: 'IT',
  PT: 'IT+ES+PT',
  BR: 'BR',
  MX: 'MX',
  AR: 'AR+CL+CO',
  AU: 'AU+NZ',
  NZ: 'AU+NZ',
  JP: 'JP',
}

export const pinterestRegion = (code: string): string | undefined => PINTEREST[code.toUpperCase()]

/** Region switch label for the UI. */
export const regionLabel = (code: string): string =>
  code === 'ALL' ? 'All' : code === 'GLOBAL' ? 'Global' : code.toUpperCase()
