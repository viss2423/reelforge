/**
 * How a device reaches this computer, from what the server can actually observe: the remote
 * address of its connection (and, for Tailscale peers, the host's own `tailscale status`).
 *
 * - 100.64.0.0/10 and fd7a:115c:a1e0::/48 are Tailscale addresses.
 * - Whether a Tailscale connection is direct or relayed (DERP) is NOT visible in the packets;
 *   only the host's Tailscale daemon knows. `tailscalePath` reads it from `tailscale status`
 *   and says "idle" when the daemon has no current path to report, rather than guessing.
 */
import { isIP } from 'node:net'
import { isTailscaleIp } from './interfaces.ts'
import type { TailscalePeer, TailscaleStatus } from './tailscale.ts'

export type ConnectionKind =
  /** The host itself (loopback). */
  | 'this-computer'
  /** Private address on the home network (RFC 1918, link-local, ULA). */
  | 'lan'
  | 'tailscale'
  /** A public address: port forwarding or a reverse proxy without forwarding headers. */
  | 'internet'
  | 'unknown'

/** Strips the IPv4-mapped IPv6 prefix and zone ids. */
export const normalizeAddress = (address: string | undefined): string | undefined => {
  if (!address) return undefined
  let a = address.trim()
  if (a.startsWith('::ffff:') && isIP(a.slice(7)) === 4) a = a.slice(7)
  const zone = a.indexOf('%')
  if (zone > 0) a = a.slice(0, zone)
  return isIP(a) ? a.toLowerCase() : undefined
}

const v4 = (a: string): number[] => a.split('.').map(Number)

/** Classifies a remote address. Pure. */
export const classifyAddress = (address: string | undefined): ConnectionKind => {
  const a = normalizeAddress(address)
  if (!a) return 'unknown'
  if (isIP(a) === 4) {
    const [x = 0, y = 0] = v4(a)
    if (x === 127) return 'this-computer'
    if (isTailscaleIp(a)) return 'tailscale'
    if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)) return 'lan'
    if (x === 169 && y === 254) return 'lan'
    return 'internet'
  }
  if (a === '::1') return 'this-computer'
  if (a.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  if (/^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a)) return 'lan'
  return 'internet'
}

/**
 * The client address of a request. A loopback connection carrying `X-Forwarded-For` was
 * relayed by a proxy on this machine (e.g. `tailscale serve`): its first hop is the client.
 * Forwarding headers from anywhere else are ignored (they are trivially forged).
 */
export const clientAddress = (
  remoteAddress: string | undefined,
  headers: Record<string, string | string[] | undefined>,
): { address: string | undefined; proxied: boolean } => {
  const remote = normalizeAddress(remoteAddress)
  if (remote && classifyAddress(remote) === 'this-computer') {
    const xff = headers['x-forwarded-for']
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]
    const forwarded = normalizeAddress(first)
    if (forwarded) return { address: forwarded, proxied: true }
  }
  return { address: remote, proxied: false }
}

export interface TailscalePath {
  /**
   * direct: peer-to-peer UDP. relayed: through a DERP server or a peer relay (throughput is
   * capped). idle: no recent traffic, so Tailscale reports no path (it is set up on demand).
   */
  state: 'direct' | 'relayed' | 'idle'
  /** DERP region code (e.g. "fra") or peer relay address when relayed. */
  via?: string
  /** The peer's host name in the tailnet. */
  peer?: string
}

/** The current Tailscale path to the peer owning `address`, from `tailscale status`. Pure. */
export const tailscalePath = (
  status: TailscaleStatus | undefined,
  address: string | undefined,
): TailscalePath | undefined => {
  const a = normalizeAddress(address)
  if (!status?.peers || !a) return undefined
  const peer: TailscalePeer | undefined = status.peers.find((p) =>
    p.ips.some((ip) => normalizeAddress(ip) === a),
  )
  if (!peer) return undefined
  const name = peer.hostName ? { peer: peer.hostName } : {}
  if (peer.curAddr) return { state: 'direct', ...name }
  if (peer.peerRelay) return { state: 'relayed', via: peer.peerRelay, ...name }
  if (peer.active && peer.relay) return { state: 'relayed', via: peer.relay, ...name }
  return { state: 'idle', ...name }
}
