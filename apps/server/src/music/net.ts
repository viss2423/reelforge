/**
 * Polite HTTP for the music sources: per-source request spacing (well under each API's
 * published limits), a cooldown after 429/503 honouring Retry-After, timeouts, an honest
 * User-Agent and only public https URLs (track URLs come from third-party API responses).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'

export type FetchLike = typeof fetch

export const USER_AGENT =
  'ReelForge/0.1 (+https://github.com/viss2423/reelforge; self-hosted editor)'

export class SourceUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SourceUnavailableError'
  }
}

/** Rejects anything but https URLs to public host names (no IP literals, no localhost). */
export const assertPublicHttps = (raw: string): URL => {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`invalid URL: ${raw.slice(0, 100)}`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (
    url.protocol !== 'https:' ||
    isIP(host) !== 0 ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  )
    throw new Error(`refusing to fetch ${url.protocol}//${host}`)
  return url
}

/**
 * Spacing + cooldown for one API. With a `file` the cooldown outlives the process: a catalogue
 * that asked for a day of rest gets it, however often the server restarts.
 */
export class RateGate {
  readonly #minIntervalMs: number
  readonly #now: () => number
  #next = 0
  #coolUntil = 0
  readonly #file: string | undefined

  constructor(minIntervalMs: number, now: () => number = Date.now, file?: string) {
    this.#minIntervalMs = minIntervalMs
    this.#now = now
    this.#file = file
    if (!file) return
    try {
      const until = Number(readFileSync(file, 'utf8'))
      // Retry-After is capped at a day: anything later is a changed clock.
      if (until - now() <= 24 * 3_600_000) this.#coolUntil = until || 0
    } catch {
      // Never asked to wait.
    }
  }

  /** Milliseconds until the source may be called again after a 429 (0 = available). */
  get coolingMs(): number {
    return Math.max(0, this.#coolUntil - this.#now())
  }

  /** Waits for the next slot. Throws when cooling down (callers fall back to the cache). */
  async acquire(signal?: AbortSignal): Promise<void> {
    this.#open()
    const now = this.#now()
    const at = Math.max(now, this.#next)
    this.#next = at + this.#minIntervalMs
    const wait = at - now
    if (wait <= 0) return
    try {
      await abortableDelay(wait, signal)
    } catch (err) {
      // Not used after all: a search typed on past must not make the next one wait.
      if (this.#next === at + this.#minIntervalMs) this.#next = at
      throw err
    }
    // Refused to another one while this one waited: a long reading ends here, not after its rest.
    this.#open()
  }

  #open(): void {
    if (this.coolingMs > 0)
      throw new SourceUnavailableError(`rate limited for ${Math.ceil(this.coolingMs / 1000)} s`)
  }

  coolDown(ms: number): void {
    this.#coolUntil = Math.max(this.#coolUntil, this.#now() + ms)
    if (!this.#file) return
    try {
      mkdirSync(path.dirname(this.#file), { recursive: true })
      writeFileSync(this.#file, String(this.#coolUntil))
    } catch {
      // Kept in memory for this run.
    }
  }
}

const REST_FIRST_MS = 5 * 60_000
const REST_MAX_MS = 6 * 3_600_000

/**
 * Hosts that recently gave no answer at all. Work nobody waits for skips them, so one dead
 * download server costs one timeout and not one per song; each further failure doubles the rest.
 */
export class HostRest {
  readonly #now: () => number
  readonly #hosts = new Map<string, { failures: number; until: number }>()

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  resting(url: string): boolean {
    return (this.#hosts.get(hostOf(url))?.until ?? 0) > this.#now()
  }

  failed(url: string): void {
    const host = hostOf(url)
    const now = this.#now()
    const last = this.#hosts.get(host)
    // Songs fetched at the same time fail together: that is one failure.
    if (last && last.until > now) return
    const failures = (last?.failures ?? 0) + 1
    this.#hosts.set(host, {
      failures,
      until: now + Math.min(REST_MAX_MS, REST_FIRST_MS * 2 ** (failures - 1)),
    })
  }

  answered(url: string): void {
    this.#hosts.delete(hostOf(url))
  }
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

const abortableDelay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal!.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

const retryAfterMs = (res: Response): number => {
  const h = res.headers.get('retry-after')
  const s = h ? Number(h) : NaN
  return Number.isFinite(s) && s > 0 ? Math.min(s, 24 * 3600) * 1000 : 60_000
}

/** GET JSON through a rate gate. */
export const getJson = async (
  fetchImpl: FetchLike,
  gate: RateGate,
  url: string,
  opts: { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<unknown> => {
  assertPublicHttps(url)
  await gate.acquire(opts.signal)
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  let res: Response
  try {
    res = await fetchImpl(url, {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT, ...opts.headers },
      signal,
      redirect: 'follow',
    })
  } catch (err) {
    if (opts.signal?.aborted) throw err
    throw new SourceUnavailableError(
      timeout.aborted
        ? 'timed out'
        : `offline (${err instanceof Error ? err.message : String(err)})`,
    )
  }
  if (res.status === 429 || res.status === 503) {
    gate.coolDown(retryAfterMs(res))
    throw new SourceUnavailableError(`rate limited (HTTP ${res.status})`)
  }
  if (!res.ok) throw new SourceUnavailableError(`HTTP ${res.status}`)
  return res.json()
}
