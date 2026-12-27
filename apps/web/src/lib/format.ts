import { US_PER_SECOND } from '@reelforge/core'

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** 1536 → "1.5 KB". Uses 1024 steps (what file managers show). */
export const formatBytes = (bytes: number, digits = 1): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const i = Math.min(UNITS.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const v = bytes / 1024 ** i
  return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : digits)} ${UNITS[i]}`
}

/** Microseconds → "0:07" / "1:02:03" (no fractions; for durations on cards). */
export const formatDuration = (us: number): string => {
  const total = Math.max(0, Math.round(us / US_PER_SECOND))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** "About 40 s left", in steps a person would use. */
export const secondsLeft = (s: number): string => {
  if (s <= 5) return 'A few seconds left'
  if (s <= 55) return `About ${Math.ceil(s / 5) * 5} s left`
  const m = Math.max(1, Math.round(s / 60))
  if (m < 60) return `About ${m} min left`
  return `About ${Math.round(m / 60)} h left`
}

/** The same from microseconds, as jobs have it. */
export const formatEta = (us: number | undefined): string =>
  us === undefined || !Number.isFinite(us) ? '' : secondsLeft(us / US_PER_SECOND)

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
const STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['second', 60],
  ['minute', 60],
  ['hour', 24],
  ['day', 7],
  ['week', 4.345],
  ['month', 12],
  ['year', Number.POSITIVE_INFINITY],
]

/** ISO date → "3 minutes ago". */
export const formatRelative = (iso: string, now = Date.now()): string => {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  let v = (t - now) / 1000
  for (const [unit, size] of STEPS) {
    if (Math.abs(v) < size) return rtf.format(Math.round(v), unit)
    v /= size
  }
  return ''
}

/** ISO date → compact age for tight spots (cards, chips): "just now", "4m ago", "3h ago", "2d ago". */
export const formatAgo = (iso: string, now = Date.now()): string => {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (now - t) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86_400)}d ago`
}

/** The song a template asks for, with its tempo once: many hints already name it. */
export const songHint = ({ title, bpm }: { title: string; bpm?: number }): string =>
  bpm && !/\bBPM\b/i.test(title) ? `${title} · ${bpm} BPM` : title
