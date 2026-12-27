/**
 * Chunked, resumable, parallel uploader.
 *
 * Designed for multi-GB 4K phone videos: the file is never read into memory — each chunk is
 * a `Blob.slice()` view streamed by the browser. Chunks (size dictated by the server,
 * normally 8 MB) are sent `parallel` at a time, each retried with exponential backoff: a
 * lost connection for up to 5 minutes (resuming the moment the browser is back online),
 * 5xx / 408 / 429 replies a few times. Upload ids are remembered per file fingerprint in
 * IndexedDB so an interrupted upload (tab closed, network lost) resumes from the chunks the
 * server already has (`GET /api/uploads/:id`).
 */
import {
  fingerprintPlan,
  PHOTO_HEAD,
  pictureFingerprintPlan,
  type Asset,
  type FingerprintPlan,
} from '@reelforge/core'
import { backoffDelay, isAbortError, sleep } from '@/lib/backoff.ts'
import { idbDelete, idbGet, idbSet } from '@/lib/idb.ts'
import { chunkSizeFor, recordUplink, uplinkEstimate } from '@/lib/uplink.ts'
import { ApiError, type ApiClient } from './client.ts'

export interface UploadPlace {
  projectId: string
  slot: number
}

export interface UploadProgress {
  loaded: number
  total: number
}

export interface ChunkRequest {
  url: string
  blob: Blob
  headers: Record<string, string>
  signal: AbortSignal
  /** Bytes of this chunk sent so far (may be called many times). */
  onProgress: (loaded: number) => void
}

/** Sends one chunk; rejects with `ApiError` (status 0 for network failures) or AbortError. */
export type ChunkSender = (req: ChunkRequest) => Promise<void>

export interface ResumeRecord {
  uploadId: string
  chunkSize: number
  createdAt: number
}

export interface ResumeStore {
  get(fingerprint: string): Promise<ResumeRecord | undefined>
  set(fingerprint: string, rec: ResumeRecord): Promise<void>
  delete(fingerprint: string): Promise<void>
}

/** IndexedDB-backed resume store; failures degrade to "no resume" rather than failing uploads. */
export const idbResumeStore: ResumeStore = {
  get: (fp) => idbGet<ResumeRecord>('uploads', fp).catch(() => undefined),
  set: (fp, rec) => idbSet('uploads', fp, rec).catch(() => undefined),
  delete: (fp) => idbDelete('uploads', fp).catch(() => undefined),
}

/**
 * A chunk that neither sends nor is answered for this long is on a dead connection. When a
 * phone changes network the old one gives no error for minutes, so the chunk is sent again.
 */
const STALL_MS = 45_000

/** Byte-accurate progress via XMLHttpRequest (fetch has no upload progress). */
export const xhrChunkSender: ChunkSender = ({ url, blob, headers, signal, onProgress }) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const xhr = new XMLHttpRequest()
    const onAbort = () => xhr.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    let stalled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const alive = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stalled = true
        xhr.abort()
      }, STALL_MS)
    }
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    xhr.open('PUT', url)
    xhr.withCredentials = true
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
    xhr.upload.onprogress = (e) => {
      alive()
      onProgress(e.loaded)
    }
    xhr.onload = () => {
      done()
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new ApiError(xhr.status, `chunk upload failed (${xhr.status})`, xhr.responseText))
    }
    xhr.onerror = () => {
      done()
      reject(new ApiError(0, 'network error during chunk upload'))
    }
    xhr.onabort = () => {
      done()
      reject(
        stalled
          ? new ApiError(0, 'the connection stopped responding')
          : new DOMException('Aborted', 'AbortError'),
      )
    }
    alive()
    xhr.send(blob)
  })

export interface UploaderOptions {
  api: ApiClient
  sendChunk?: ChunkSender
  resume?: ResumeStore
  /** Concurrent chunk requests per file. */
  parallel?: number
  /** Retries per chunk before giving up on server errors (5xx, 408, 429). */
  maxRetries?: number
  /**
   * How long a chunk keeps retrying through a lost connection (no answer at all) before the
   * upload fails. Phones drop out for tens of seconds when switching networks, entering a
   * lift or when Tailscale re-routes; a retry count ran out after ~20 s.
   */
  networkGraceMs?: number
  /** Base delay for backoff (ms). */
  retryBaseMs?: number
  /** Clock (tests). */
  now?: () => number
  /** Learned link throughput (lib/uplink.ts by default). */
  link?: LinkEstimate
}

export interface LinkEstimate {
  /** Bytes per second, if known. */
  estimate(): number | undefined
  record(bytes: number, ms: number): void
}

/** Longest pause between retries while the connection is down: recovery is noticed fast. */
const NETWORK_RETRY_MAX_MS = 10_000
/**
 * The most one try and the pause after it take. More on the clock is a phone that was put away:
 * nothing was tried then, so it does not count as a lost connection.
 */
const ROUND_MAX_MS = 60_000

/** No answer at all (as opposed to an error reply from the host). */
const isNetworkError = (err: unknown): boolean =>
  err instanceof ApiError ? err.status === 0 : true

/**
 * Sleeps `ms`, but wakes as soon as the browser reports it is back online (when it is
 * offline now), so an upload resumes the moment the phone reconnects.
 */
export const pauseForNetwork = (ms: number, signal: AbortSignal | undefined): Promise<void> => {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  if (!offline || typeof window === 'undefined') return sleep(ms, signal)
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  const online = () => ctrl.abort(new DOMException('online', 'AbortError'))
  window.addEventListener('online', online, { once: true })
  return sleep(ms, ctrl.signal)
    .catch((err: unknown) => {
      if (signal?.aborted) throw err
    })
    .finally(() => {
      window.removeEventListener('online', online)
      signal?.removeEventListener('abort', onAbort)
    })
}

export interface UploadFileOptions {
  /** The place in a reel the host makes: it takes the file from there. */
  reel?: UploadPlace
  signal?: AbortSignal
  onProgress?: (p: UploadProgress) => void
}

/** Identity of a local file for resume purposes (no hashing: hashing 1 GB would be slow). */
export const fileFingerprint = (file: File): string =>
  `${file.name}|${file.size}|${file.lastModified}|${file.type}`

/**
 * Hashes the full file in bounded chunks so the host can recognise a duplicate before
 * uploading. If WebCrypto is unavailable, the host checks when the upload completes.
 */
export const contentFingerprint = async (
  file: Blob,
  signal?: AbortSignal,
  planOf?: (file: Blob) => Promise<FingerprintPlan | undefined>,
): Promise<string | undefined> => {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return undefined
  try {
    const plan = planOf ? await planOf(file) : fingerprintPlan(file.size)
    if (!plan) return undefined
    const prefix = new TextEncoder().encode(plan.prefix)
    const hashes = new Uint8Array(prefix.length + plan.ranges.length * 32)
    hashes.set(prefix)
    for (const [index, [start, end]] of plan.ranges.entries()) {
      signal?.throwIfAborted()
      const bytes = await file.slice(start, end).arrayBuffer()
      hashes.set(new Uint8Array(await subtle.digest('SHA-256', bytes)), prefix.length + index * 32)
    }
    const digest = new Uint8Array(await subtle.digest('SHA-256', hashes))
    return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

/** Of the picture alone: the notes of a photo are not the same each time it is picked. */
const ofPicture = async (file: Blob): Promise<FingerprintPlan | undefined> =>
  pictureFingerprintPlan(file.size, new Uint8Array(await file.slice(0, PHOTO_HEAD).arrayBuffer()))

/** Thrown inside an attempt when the host already has the file. */
class AlreadyUploaded extends Error {
  readonly asset: Asset
  constructor(asset: Asset) {
    super('already uploaded')
    this.asset = asset
  }
}

class UploadExpired extends Error {}

/** Throws `UploadExpired` when the host's reply means it no longer knows the upload. */
const expired = (err: unknown): void => {
  if (err instanceof ApiError && (err.status === 404 || err.status === 410))
    throw new UploadExpired()
}

export class Uploader {
  private readonly api: ApiClient
  private readonly sendChunk: ChunkSender
  private readonly resume: ResumeStore
  private readonly parallel: number
  private readonly maxRetries: number
  private readonly networkGraceMs: number
  private readonly retryBaseMs: number
  private readonly now: () => number
  private readonly link: LinkEstimate

  constructor(opts: UploaderOptions) {
    this.link = opts.link ?? { estimate: uplinkEstimate, record: recordUplink }
    this.api = opts.api
    this.sendChunk = opts.sendChunk ?? xhrChunkSender
    this.resume = opts.resume ?? idbResumeStore
    this.parallel = Math.max(1, opts.parallel ?? 3)
    this.maxRetries = opts.maxRetries ?? 6
    this.networkGraceMs = opts.networkGraceMs ?? 5 * 60_000
    this.retryBaseMs = opts.retryBaseMs ?? 500
    this.now = opts.now ?? Date.now
  }

  /** Uploads `file` and resolves with the created Asset. Rejects with AbortError on cancel. */
  async upload(file: File, opts: UploadFileOptions = {}): Promise<Asset> {
    const fp = fileFingerprint(file)
    try {
      try {
        return await this.attempt(file, fp, opts)
      } catch (err) {
        if (!(err instanceof UploadExpired)) throw err
        // The server forgot the upload (expired/garbage-collected): start over once.
        await this.resume.delete(fp)
        return await this.attempt(file, fp, opts)
      }
    } catch (err) {
      if (!(err instanceof AlreadyUploaded)) throw err
      // Same content is already in the library: reuse it, nothing was sent.
      opts.onProgress?.({ loaded: file.size, total: file.size })
      return err.asset
    }
  }

  private async attempt(file: File, fp: string, opts: UploadFileOptions): Promise<Asset> {
    const { signal } = opts
    signal?.throwIfAborted()
    const { uploadId, chunkSize, received } = await this.session(file, fp, signal, opts.reel)
    const total = file.size
    const count = Math.ceil(total / chunkSize)
    const sizeOf = (i: number) => Math.min(chunkSize, total - i * chunkSize)

    let done = 0
    const pending: number[] = []
    for (let i = 0; i < count; i++) {
      if (received.has(i)) done += sizeOf(i)
      else pending.push(i)
    }
    const inflight = new Map<number, number>()
    let lastReport = -1
    const report = () => {
      let loaded = done
      for (const v of inflight.values()) loaded += v
      if (loaded !== lastReport) {
        lastReport = loaded
        opts.onProgress?.({ loaded, total })
      }
    }
    report()

    // One failing chunk cancels its siblings instead of letting them burn bandwidth.
    const ctrl = new AbortController()
    const onOuterAbort = () => ctrl.abort(signal?.reason)
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    const headers = this.api.authHeaders()
    let inMemory = false
    const piece = async (index: number): Promise<Blob> => {
      const part = file.slice(index * chunkSize, index * chunkSize + sizeOf(index))
      return inMemory ? new Blob([await part.arrayBuffer()]) : part
    }
    let next = 0
    let sent = 0
    const started = this.now()
    const worker = async () => {
      while (next < pending.length) {
        const index = pending[next++]!
        await this.sendWithRetry(
          {
            url: this.api.chunkUrl(uploadId, index),
            blob: await piece(index),
            headers,
            signal: ctrl.signal,
            onProgress: (loaded) => {
              inflight.set(index, loaded)
              report()
            },
          },
          () => inflight.set(index, 0),
        )
        inflight.delete(index)
        done += sizeOf(index)
        sent += sizeOf(index)
        report()
      }
    }
    const send = () =>
      Promise.all(
        Array.from({ length: Math.min(this.parallel, pending.length) }, async () => {
          try {
            await worker()
          } catch (err) {
            ctrl.abort(err)
            throw err
          }
        }),
      )
    // Repeating this is safe: the host answers with the asset it already registered.
    const finish = () =>
      this.retrying(() => this.api.completeUpload(uploadId, signal), signal, expired)
    try {
      await send()
      signal?.throwIfAborted()
      // What the link really carried (outages included): sizes the next upload's chunks.
      this.link.record(sent, this.now() - started)
      let asset: Asset
      try {
        asset = await finish()
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err
        // The host has not got what is on the phone. A browser that sends the wrong part of a
        // file still reads the right one: what is missing goes again, read here first.
        inMemory = true
        const here = new Set(
          (await this.retrying(() => this.api.uploadStatus(uploadId, signal), signal, expired))
            .received,
        )
        done = 0
        next = 0
        pending.length = 0
        for (let i = 0; i < count; i++) {
          if (here.has(i)) done += sizeOf(i)
          else pending.push(i)
        }
        report()
        await send()
        signal?.throwIfAborted()
        asset = await finish()
      }
      await this.resume.delete(fp)
      return asset
    } catch (err) {
      // Not even then: the next try starts from nothing, with the file as it is by then.
      if (err instanceof ApiError && err.status === 409) await this.resume.delete(fp)
      throw err
    } finally {
      signal?.removeEventListener('abort', onOuterAbort)
    }
  }

  /** Resumes a known upload for this file or starts a new one. */
  private async session(
    file: File,
    fp: string,
    signal: AbortSignal | undefined,
    reel?: UploadPlace,
  ): Promise<{ uploadId: string; chunkSize: number; received: Set<number> }> {
    const known = await this.resume.get(fp)
    if (known) {
      try {
        const status = await this.retrying(
          () => this.api.uploadStatus(known.uploadId, signal),
          signal,
        )
        if (reel)
          await this.retrying(() => this.api.wantUpload(known.uploadId, reel, signal), signal)
        return { ...known, received: new Set(status.received) }
      } catch (err) {
        if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 410)) throw err
        await this.resume.delete(fp)
      }
    }
    const fingerprint = await contentFingerprint(file, signal)
    const picture = file.type.startsWith('image/')
      ? await contentFingerprint(file, signal, ofPicture)
      : undefined
    signal?.throwIfAborted()
    // Smaller chunks on a slow link: a dropped connection then loses less work.
    const preferred = chunkSizeFor(this.link.estimate(), this.parallel)
    const init = await this.retrying(
      () =>
        this.api.initUpload({
          name: file.name,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          ...(fingerprint ? { fingerprint } : {}),
          ...(picture ? { picture } : {}),
          ...(preferred ? { chunkSize: preferred } : {}),
          ...(reel ? { reel } : {}),
        }),
      signal,
    )
    if ('duplicate' in init && init.duplicate === true)
      throw new AlreadyUploaded(init.asset as Asset)
    const { uploadId, chunkSize } = init as { uploadId: string; chunkSize: number }
    if (!uploadId) throw new Error('unexpected upload response')
    await this.resume.set(fp, { uploadId, chunkSize, createdAt: Date.now() })
    return { uploadId, chunkSize, received: new Set() }
  }

  private async sendWithRetry(req: ChunkRequest, onRetry: () => void): Promise<void> {
    await this.retrying(
      () => this.sendChunk(req),
      req.signal,
      (err) => {
        expired(err)
        onRetry()
      },
    )
  }

  /**
   * Runs `fn`, retrying retryable failures with backoff: error replies from the host up to
   * `maxRetries` times, a lost connection for up to `networkGraceMs` (waking early when the
   * browser comes back online).
   */
  private async retrying<T>(
    fn: () => Promise<T>,
    signal: AbortSignal | undefined,
    onError?: (err: unknown) => void,
  ): Promise<T> {
    let serverFailures = 0
    let down = 0
    let last: number | undefined
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn()
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) throw err
        onError?.(err)
        if (err instanceof ApiError && !err.retryable) throw err
        if (isNetworkError(err)) {
          const now = this.now()
          down += Math.min(now - (last ?? now), ROUND_MAX_MS)
          last = now
          if (down >= this.networkGraceMs) throw err
          await pauseForNetwork(
            backoffDelay(attempt, { base: this.retryBaseMs, max: NETWORK_RETRY_MAX_MS }),
            signal,
          )
        } else {
          down = 0
          last = undefined
          if (++serverFailures > this.maxRetries) throw err
          await sleep(backoffDelay(attempt, { base: this.retryBaseMs, max: 30_000 }), signal)
        }
      }
    }
  }
}
