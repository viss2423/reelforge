import { describeDevice } from '@/api/auth.ts'

/** Names the host gives devices that paired without telling it what they are. */
const GENERIC = new Set(['this computer', 'device', ''])

export interface NamedDevice {
  id: string
  name: string
  userAgent?: string | undefined
  createdAt?: string | undefined
}

const pairedOn = (iso: string | undefined): string | undefined => {
  if (!iso) return undefined
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? undefined
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/**
 * Display names for the paired-devices list: a generic name ("This computer") becomes the
 * real platform and browser from its user agent ("Windows · Chrome"), and names that still
 * collide get the pairing date (or a number) so two rows never read the same.
 */
export const deviceLabels = (devices: readonly NamedDevice[]): Map<string, string> => {
  const base = devices.map((d) => {
    const generic = GENERIC.has(d.name.trim().toLowerCase())
    return {
      d,
      label: generic && d.userAgent ? describeDevice(d.userAgent) : d.name.trim() || 'Device',
    }
  })
  const count = new Map<string, number>()
  for (const { label } of base) count.set(label, (count.get(label) ?? 0) + 1)
  const out = new Map<string, string>()
  const seen = new Map<string, number>()
  for (const { d, label } of base) {
    if ((count.get(label) ?? 0) < 2) {
      out.set(d.id, label)
      continue
    }
    const n = (seen.get(label) ?? 0) + 1
    seen.set(label, n)
    const when = pairedOn(d.createdAt)
    out.set(d.id, when ? `${label} · paired ${when}` : `${label} (${n})`)
  }
  // Same label and same day: fall back to numbering.
  const final = new Map<string, number>()
  for (const v of out.values()) final.set(v, (final.get(v) ?? 0) + 1)
  const again = new Map<string, number>()
  for (const [id, v] of out) {
    if ((final.get(v) ?? 0) < 2) continue
    const n = (again.get(v) ?? 0) + 1
    again.set(v, n)
    out.set(id, `${v} (${n})`)
  }
  return out
}
