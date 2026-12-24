/**
 * Authentication service: issues device tokens (pairing / loopback), resolves tokens to
 * devices on every request, and revokes devices.
 *
 * Token lookups hit an in-memory cache (hash → device) so the hot path — every API request,
 * media range request and WebSocket — costs one SHA-256 and a Map lookup.
 *
 * Presence: every authenticated request and every WebSocket heartbeat marks the device as
 * seen (in memory, exact), with its client address and web build. The database row
 * (`last_seen_at`, `last_address`, `client_build`) is written at most once a minute per
 * device, or at once when the address or build changed.
 */
import { newId } from '@reelforge/core'
import type { DeviceRecord, SqliteStore } from '../db/store.ts'
import { generateToken, hashToken, isTokenShaped } from './tokens.ts'
import { PairingCodes, type PairingOptions } from './pairing.ts'

export {
  OFFER_MS,
  PairingClosedError,
  PairingCodes,
  PairingRateLimitedError,
  RateLimiter,
} from './pairing.ts'
export * from './tokens.ts'

const TOUCH_INTERVAL_MS = 60_000
const CACHE_LIMIT = 1_000
const BUILD_RE = /^[0-9A-Za-z._-]{1,40}$/

/** What a request tells about the client, recorded with the device's presence. */
export interface ClientSeen {
  address?: string | undefined
  /** Relayed by a proxy on this machine (e.g. `tailscale serve`). */
  proxied?: boolean | undefined
  /** Web build the client runs (`x-reelforge-build`); ignored unless it looks like one. */
  build?: string | undefined
}

/** In-memory presence of a device (since this server started). */
export interface Presence {
  /** Last authenticated request or WebSocket message (ms). */
  seenAt: number
  address?: string
  proxied: boolean
  build?: string
  /** Open event sockets right now. */
  sockets: number
}

export interface IssuedToken {
  token: string
  deviceId: string
  device: DeviceRecord
}

export class AuthService {
  readonly pairing: PairingCodes
  readonly #store: SqliteStore
  readonly #now: () => number
  /** base64 hash → device (or null for a known-bad token, to absorb repeated bad requests). */
  readonly #cache = new Map<string, DeviceRecord | null>()
  readonly #touched = new Map<string, number>()
  readonly #presence = new Map<string, Presence>()
  readonly #revokeListeners = new Set<(deviceId: string) => void>()

  constructor(store: SqliteStore, opts: PairingOptions = {}) {
    this.#store = store
    this.#now = opts.now ?? Date.now
    this.pairing = new PairingCodes(opts)
  }

  /** Creates a device and returns its (only ever shown once) token. */
  issue(deviceName: string, userAgent?: string): IssuedToken {
    const token = generateToken()
    const name = deviceName.trim().slice(0, 100) || 'Device'
    const device = this.#store.insertDevice({
      id: newId('d'),
      name,
      tokenHash: hashToken(token),
      ...(userAgent ? { userAgent: userAgent.slice(0, 300) } : {}),
      createdAt: new Date(this.#now()).toISOString(),
    })
    this.#cache.clear() // drop cached negative entries
    return { token, deviceId: device.id, device }
  }

  /** Pairs a new device with the rotating code. Returns undefined for a wrong code. */
  pair(
    code: string,
    deviceName: string,
    client: string,
    userAgent?: string,
    internet = false,
  ): IssuedToken | undefined {
    if (!this.pairing.consume(code, client, internet)) return undefined
    return this.issue(deviceName, userAgent)
  }

  /** Resolves a token to its device (undefined if unknown or revoked) and marks it seen. */
  authenticate(token: string | undefined, client?: ClientSeen): DeviceRecord | undefined {
    if (!token || !isTokenShaped(token)) return undefined
    const hash = hashToken(token)
    const key = hash.toString('base64')
    let device = this.#cache.get(key)
    if (device === undefined) {
      device = this.#store.deviceByTokenHash(hash) ?? null
      if (this.#cache.size >= CACHE_LIMIT) this.#cache.clear()
      this.#cache.set(key, device)
    }
    if (!device) return undefined
    this.seen(device, client)
    return device
  }

  /**
   * Marks `device` as active now (requests, WebSocket heartbeats). Cheap: a Map update, and
   * a database write at most once a minute unless the address or build changed.
   */
  seen(device: DeviceRecord, client: ClientSeen = {}): void {
    const now = this.#now()
    const build = client.build && BUILD_RE.test(client.build) ? client.build : undefined
    const prev = this.#presence.get(device.id)
    const presence: Presence = {
      seenAt: now,
      proxied: client.address ? client.proxied === true : (prev?.proxied ?? false),
      sockets: prev?.sockets ?? 0,
    }
    const address = client.address ?? prev?.address
    if (address) presence.address = address
    const b = build ?? prev?.build
    if (b) presence.build = b
    this.#presence.set(device.id, presence)
    const changed =
      (client.address !== undefined && client.address !== device.lastAddress) ||
      (build !== undefined && build !== device.clientBuild)
    if (!changed && now - (this.#touched.get(device.id) ?? 0) < TOUCH_INTERVAL_MS) return
    this.#touched.set(device.id, now)
    device.lastSeenAt = new Date(now).toISOString()
    if (client.address) device.lastAddress = client.address
    if (build) device.clientBuild = build
    this.#store.touchDevice(device.id, device.lastSeenAt, {
      ...(client.address ? { address: client.address } : {}),
      ...(build ? { build } : {}),
    })
  }

  /** Counts an open event socket for the device; call the returned function on close. */
  socketOpened(device: DeviceRecord, client?: ClientSeen): () => void {
    this.seen(device, client)
    const p = this.#presence.get(device.id)!
    p.sockets++
    let open = true
    return () => {
      if (!open) return
      open = false
      const now = this.#presence.get(device.id)
      if (now) now.sockets = Math.max(0, now.sockets - 1)
    }
  }

  /** Presence since this server started (undefined: not seen since). */
  presence(deviceId: string): Presence | undefined {
    const p = this.#presence.get(deviceId)
    return p ? { ...p } : undefined
  }

  listDevices(): DeviceRecord[] {
    return this.#store.listDevices()
  }

  /** Revokes a device; its token stops working immediately and listeners (WS) are told. */
  revoke(deviceId: string): boolean {
    const removed = this.#store.deleteDevice(deviceId)
    if (!removed) return false
    this.#cache.clear()
    this.#touched.delete(deviceId)
    this.#presence.delete(deviceId)
    for (const listener of this.#revokeListeners) listener(deviceId)
    return true
  }

  /** Subscribes to revocations (used to close the device's open WebSockets). */
  onRevoke(listener: (deviceId: string) => void): () => void {
    this.#revokeListeners.add(listener)
    return () => this.#revokeListeners.delete(listener)
  }
}

/**
 * True when the request comes from this machine and was not relayed by a proxy. A local
 * reverse proxy (or Tailscale Serve/Funnel) connects from loopback on behalf of remote
 * clients and adds forwarding headers, so their presence disqualifies the request.
 */
export const isLoopbackRequest = (
  remoteAddress: string | undefined,
  headers: Record<string, string | string[] | undefined>,
): boolean => {
  if (headers['x-forwarded-for'] !== undefined || headers.forwarded !== undefined) return false
  if (headers['x-real-ip'] !== undefined) return false
  if (!remoteAddress) return false
  const addr = remoteAddress.startsWith('::ffff:') ? remoteAddress.slice(7) : remoteAddress
  return addr === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(addr)
}
