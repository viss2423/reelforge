/**
 * "Your reel is ready" on the phone, with the app closed. One subscription per paired device,
 * gone with the device or when the push service says so. A device that shows the reel at that
 * moment is not told what it can see: it is asked first, over its open socket, and a page that
 * sleeps does not answer.
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ReelStatus, ServerEvent } from '@reelforge/core'
import type { SqliteStore } from '../db/store.ts'
import type { AppLogger } from '../logger.ts'
import { createPushKeys, encrypt, Vapid, type PushKeys, type PushTarget } from './webpush.ts'

const SETTING = 'push.subscriptions'
/** What was not handed over yet: a restart does not swallow it. */
const DUE = 'push.due'
/** Kept by the push service for a phone that is off. */
const TTL_S = 24 * 3600
const TIMEOUT_MS = 15_000
/** The computer can be without a network for a while. */
const RETRY_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000, 3 * 3_600_000]
const TOLD_MAX = 200

export interface Subscription extends PushTarget {
  /** Where the device has the app: a host has several addresses. */
  origin: string
}

export type PushKind =
  'reel-ready' | 'reel-failed' | 'reel-waiting' | 'export-ready' | 'export-failed' | 'test'

interface Due {
  id: string
  deviceId: string
  projectId: string
  /** Absent for exports and messages queued by earlier versions. */
  run?: string
  kind: PushKind
  at: number
}

const TITLE: Record<PushKind, string> = {
  'reel-ready': 'Your reel is ready',
  'reel-failed': 'Your reel was not finished',
  'reel-waiting': 'Open the app to send the rest',
  'export-ready': 'Your video is ready',
  'export-failed': 'The export failed',
  test: 'Notifications are on',
}

/** The push services of the browsers; the host sends to nobody else. */
const SERVICES = [
  'push.apple.com',
  'googleapis.com',
  'google.com',
  'push.services.mozilla.com',
  'notify.windows.com',
]

export const isPushService = (endpoint: string): boolean => {
  let u: URL
  try {
    u = new URL(endpoint)
  } catch {
    return false
  }
  return (
    u.protocol === 'https:' &&
    u.port === '' &&
    !u.username &&
    SERVICES.some((s) => u.hostname.endsWith(`.${s}`))
  )
}

export interface PushOptions {
  /** Folder of the key pair. */
  dir: string
  store: Pick<SqliteStore, 'getSetting' | 'setSetting' | 'getProject'>
  reelStatus: (projectId: string) => Pick<ReelStatus, 'run' | 'state'> | undefined
  log: AppLogger
  /** `sub` of the signature: an address or a page, which Apple insists on. */
  contact?: string
  allowed?: (endpoint: string) => boolean
  fetch?: typeof fetch
  retryMs?: readonly number[]
}

/** The host's key pair, made once: a new one would silence every subscription. */
export const pushKeys = async (dir: string): Promise<PushKeys> => {
  const file = path.join(dir, 'vapid.json')
  try {
    return JSON.parse(await readFile(file, 'utf8')) as PushKeys
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const keys = createPushKeys()
  await mkdir(dir, { recursive: true })
  await writeFile(`${file}.tmp`, JSON.stringify(keys), { mode: 0o600 })
  await chmod(`${file}.tmp`, 0o600)
  await rename(`${file}.tmp`, file)
  return keys
}

export class PushService {
  readonly #o: PushOptions
  readonly #vapid: Vapid
  readonly #retryMs: readonly number[]
  readonly #timers = new Set<NodeJS.Timeout>()
  readonly #stop = new AbortController()
  readonly #told = new Set<string>()
  /** Is the device showing this reel right now? (Set by the event socket.) */
  watching: (deviceId: string, projectId: string) => Promise<boolean> = () => Promise.resolve(false)

  constructor(o: PushOptions, keys: PushKeys) {
    this.#o = o
    this.#vapid = new Vapid(keys, o.contact ?? 'https://example.com')
    this.#retryMs = o.retryMs ?? RETRY_MS
  }

  static async open(o: PushOptions): Promise<PushService> {
    return new PushService(o, await pushKeys(o.dir))
  }

  get publicKey(): string {
    return this.#vapid.publicKey
  }

  has(deviceId: string): boolean {
    return deviceId in this.#all()
  }

  #all(): Record<string, Subscription> {
    return this.#o.store.getSetting<Record<string, Subscription>>(SETTING) ?? {}
  }

  /** False: not the address of a push service. */
  subscribe(deviceId: string, s: Subscription): boolean {
    if (!(this.#o.allowed ?? isPushService)(s.endpoint)) return false
    // Paired again, the same browser comes back as another device.
    const others = Object.entries(this.#all()).filter(([, o]) => o.endpoint !== s.endpoint)
    this.#o.store.setSetting(SETTING, { ...Object.fromEntries(others), [deviceId]: s })
    return true
  }

  unsubscribe(deviceId: string): void {
    const { [deviceId]: gone, ...rest } = this.#all()
    if (gone) this.#o.store.setSetting(SETTING, rest)
    const due = this.#due()
    if (due.some((d) => d.deviceId === deviceId))
      this.#owe(due.filter((d) => d.deviceId !== deviceId))
  }

  /** Exports, from the queue's own events. */
  onEvent(event: ServerEvent): void {
    if (event.type !== 'job' || event.job.kind !== 'export') return
    const { id, status, projectId } = event.job
    if (!projectId || (status !== 'done' && status !== 'failed') || this.#told.has(id)) return
    this.#told.add(id)
    if (this.#told.size > TOLD_MAX) this.#told.delete(this.#told.values().next().value!)
    void this.notify(status === 'done' ? 'export-ready' : 'export-failed', projectId)
  }

  /** Tells every device that is not looking at the reel. */
  async notify(kind: PushKind, projectId: string): Promise<void> {
    if (!this.#o.store.getProject(projectId)) return
    const reel = kind.startsWith('reel-') ? this.#o.reelStatus(projectId) : undefined
    const due = Object.keys(this.#all()).map((deviceId): Due => ({
      id: randomUUID(),
      deviceId,
      projectId,
      ...(reel && { run: reel.run }),
      kind,
      at: Date.now(),
    }))
    if (!due.length) return this.#note(kind, 'for nobody: no device asked for any', projectId)
    // Where the reel stands now takes the place of where it stood.
    const old = (d: Due) =>
      d.projectId === projectId && d.kind.startsWith('reel-') && kind.startsWith('reel-')
    this.#owe([...this.#due().filter((d) => !old(d)), ...due])
    await Promise.all(due.map((d) => this.#tell(d)))
  }

  /** What the server before this one was not rid of yet. */
  async resume(): Promise<void> {
    const due = this.#due()
    const fresh = due.filter((d) => Date.now() - d.at < TTL_S * 1000)
    if (fresh.length < due.length) this.#owe(fresh)
    await Promise.all(fresh.map((d) => this.#tell(d)))
  }

  #due(): Due[] {
    return this.#o.store.getSetting<Due[]>(DUE) ?? []
  }

  #owe(due: Due[]): void {
    this.#o.store.setSetting(DUE, due)
  }

  async #tell(due: Due, tried = 0): Promise<void> {
    const seen = await this.watching(due.deviceId, due.projectId).catch(() => false)
    if (this.#stop.signal.aborted) return
    if (seen) {
      this.#settle(due)
      this.#note(due.kind, 'held back: the reel is open on that device', due.projectId)
    } else await this.#send(due.deviceId, due.kind, due, tried)
  }

  /** What became of it, for the log: no name, no address, no device. */
  #note(kind: PushKind, what: string, projectId?: string): void {
    this.#o.log.info({ kind, ...(projectId ? { projectId } : {}) }, `notification ${what}`)
  }

  #settle(due: Due | undefined): void {
    const all = this.#due()
    if (due && all.some((d) => d.id === due.id)) this.#owe(all.filter((d) => d.id !== due.id))
  }

  async test(deviceId: string): Promise<boolean> {
    return this.#send(deviceId, 'test')
  }

  async #send(deviceId: string, kind: PushKind, due?: Due, tried = 0): Promise<boolean> {
    const to = this.#all()[deviceId]
    if (this.#stop.signal.aborted) return false
    if (due && !this.#due().some((d) => d.id === due.id)) return false
    // A sleeping host or a retry must not restart the full delivery window.
    const age = due ? Math.max(0, Date.now() - due.at) : 0
    const ttl = TTL_S - Math.floor(age / 1000)
    if (ttl <= 0) {
      this.#settle(due)
      return false
    }
    // Another edit can begin while the device answers or while the host is offline.
    if (due && kind.startsWith('reel-')) {
      const reel = this.#o.reelStatus(due.projectId)
      if (
        !reel ||
        (due.run !== undefined && reel.run !== due.run) ||
        kind !== `reel-${reel.state}`
      ) {
        this.#settle(due)
        this.#note(kind, 'held back: the reel has changed', due.projectId)
        return false
      }
    }
    const name = due && this.#o.store.getProject(due.projectId)?.name
    if (!to || (due && name === undefined)) {
      this.#settle(due)
      return false
    }
    const tag = due?.projectId ?? kind
    // Safari 18.4 and later show this without the service worker; others hand it to ours.
    const message = {
      web_push: 8030,
      notification: {
        title: TITLE[kind],
        ...(name === undefined ? {} : { body: name.slice(0, 200) }),
        tag,
        navigate: new URL(due ? `/p/${encodeURIComponent(due.projectId)}` : '/settings', to.origin)
          .href,
      },
    }
    let status = 0
    try {
      const res = await (this.#o.fetch ?? fetch)(to.endpoint, {
        method: 'POST',
        headers: {
          authorization: this.#vapid.header(to.endpoint),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(ttl),
          urgency: 'high',
          // A newer one about the same reel replaces one that was not delivered yet.
          topic: createHash('sha256').update(tag).digest('base64url').slice(0, 32),
        },
        body: new Uint8Array(encrypt(Buffer.from(JSON.stringify(message)), to)),
        redirect: 'error',
        signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      })
      status = res.status
      await res.body?.cancel()
    } catch (err) {
      if (this.#stop.signal.aborted) return false
      this.#o.log.debug({ err }, 'push service not reached')
    }
    if (status >= 200 && status < 300) {
      this.#settle(due)
      this.#note(kind, 'handed to the push service', due?.projectId)
      return true
    }
    if (status === 404 || status === 410) {
      this.#settle(due)
      this.#note(kind, 'not sent: the device no longer takes any', due?.projectId)
      // Only if the device has not subscribed anew meanwhile.
      if (this.#all()[deviceId]?.endpoint === to.endpoint) this.unsubscribe(deviceId)
      return false
    }
    const wait = this.#retryMs[tried]
    if ((status === 0 || status === 429 || status >= 500) && wait !== undefined) {
      const timer = setTimeout(() => {
        this.#timers.delete(timer)
        if (due) void this.#tell(due, tried + 1)
        else void this.#send(deviceId, kind, undefined, tried + 1)
      }, wait)
      timer.unref()
      this.#timers.add(timer)
      this.#note(kind, `is tried again in ${Math.ceil(wait / 1000)} s`, due?.projectId)
    } else {
      this.#settle(due)
      this.#o.log.warn({ status, kind }, 'notification not accepted')
    }
    return false
  }

  stop(): void {
    this.#stop.abort()
    for (const t of this.#timers) clearTimeout(t)
    this.#timers.clear()
  }
}
