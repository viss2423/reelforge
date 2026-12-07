import { describeDevice } from '@/api/auth.ts'
import type { DeviceConnection } from '@/api/host.ts'

/** How the host last saw a device connect, in words ("Tailscale, relayed (fra)"). */
export const connectionLabel = (c: DeviceConnection | undefined): string | undefined => {
  if (!c) return undefined
  const proxy = c.proxied ? ' via tailscale serve' : ''
  switch (c.kind) {
    case 'this-computer':
      return 'This computer'
    case 'lan':
      return 'Home network'
    case 'tailscale': {
      const t = c.tailscale
      if (t?.state === 'direct') return `Tailscale, direct${proxy}`
      if (t?.state === 'relayed') return `Tailscale, relayed${t.via ? ` (${t.via})` : ''}${proxy}`
      return `Tailscale${proxy}`
    }
    case 'internet':
      return `Internet${proxy}`
    default:
      return undefined
  }
}

/** Grace period after pairing before "never came back" is worth pointing out. */
export const NOT_BACK_AFTER_MS = 10 * 60_000
/** Activity this close to pairing still counts as the pairing visit itself. */
const PAIRING_VISIT_MS = 2 * 60_000

/**
 * A device that paired but was never seen again: the classic sign of a phone that skipped
 * the certificate step, or of an installed app pointing at another address.
 */
export const notBackSincePairing = (
  d: {
    createdAt?: string | undefined
    lastSeenAt?: string | undefined
    online?: boolean | undefined
  },
  now = Date.now(),
): boolean => {
  if (d.online || !d.createdAt) return false
  const created = Date.parse(d.createdAt)
  const seen = d.lastSeenAt ? Date.parse(d.lastSeenAt) : created
  if (Number.isNaN(created) || Number.isNaN(seen)) return false
  return seen - created < PAIRING_VISIT_MS && now - created > NOT_BACK_AFTER_MS
}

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
