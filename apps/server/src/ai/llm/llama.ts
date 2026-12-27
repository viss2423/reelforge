/**
 * llama.cpp `llama-server` as a lazily started, idle-unloaded child process.
 *
 * - Started on the first request (model load ≈ 2–4 s from a warm disk cache), bound to
 *   127.0.0.1 on a free port and protected by a random API key.
 * - The best device that is free now (devices.ts); when the model does not come up there in
 *   time, the next one (integrated GPU, then CPU), and that device is left alone for a while.
 * - Stopped after `idleMs` without requests, on `stop()`, and on server shutdown. A pid file
 *   lets the next run kill an instance orphaned by a crash (Windows does not kill children
 *   with their parent).
 */
import { spawn, type ChildProcess, execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Logger } from '../../contracts.ts'
import { killTree } from '../../media/kill.ts'
import { llmDeviceFor, type LlmDevicePick } from './devices.ts'
import { llamaServerArgs, type LlmInstall, type LlmTuning } from './runtime.ts'

const execFileP = promisify(execFile)

/** Default idle time before the model is unloaded (frees ~3 GB of shared memory). */
export const DEFAULT_IDLE_MS = 5 * 60_000
/** Longest load on a GPU before the next device is tried: a full card never answers. */
const GPU_READY_MS = 45_000
/** …and on the last one there is, also on a busy computer. */
const LAST_READY_MS = 180_000
/** How long a device that failed is passed over. */
const AVOID_MS = 10 * 60_000
/** Key in `avoid` for llama.cpp's own device choice. */
const DEFAULT_DEVICE = 'default'

export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })

/** Kills a llama-server left behind by a crashed previous run (only if it IS llama-server). */
export const killOrphan = async (pidFile: string): Promise<void> => {
  let pid: number
  try {
    pid = Number(readFileSync(pidFile, 'utf8').trim())
  } catch {
    return
  }
  rmSync(pidFile, { force: true })
  if (!Number.isInteger(pid) || pid <= 0) return
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileP(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        {
          windowsHide: true,
        },
      )
      if (!/llama-server/i.test(stdout)) return
      await execFileP('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
    } else {
      const comm = readFileSync(`/proc/${pid}/comm`, 'utf8')
      if (/llama-server/.test(comm)) process.kill(pid, 'SIGKILL')
    }
  } catch {
    // Already gone, or not ours.
  }
}

/** The model was still loading when its time ran out (another program holds the device). */
class NotReadyError extends Error {}

export interface LlamaServerOptions {
  install: LlmInstall
  /** Directory for the pid file. */
  runDir: string
  /** Instance name (pid file suffix) when several instances share `runDir`. */
  name?: string
  threads: number
  ctx?: number
  idleMs?: number
  /** Idle time on an integrated GPU or the CPU (default `idleMs`). */
  sharedIdleMs?: number
  /** Slots, prompt cache, KV type, MTP draft length (defaults: `DEFAULT_TUNING`). */
  tuning?: Partial<LlmTuning>
  /**
   * Chooses the offload device (default: devices.ts `llmDeviceFor`, probing the real binary;
   * with an injected `spawnServer` the choice is left to llama.cpp unless this is given).
   */
  pickDevice?: (install: LlmInstall, avoid: ReadonlySet<string>) => Promise<LlmDevicePick>
  log?: Logger
  /** Injected for tests. */
  spawnServer?: (exe: string, args: string[]) => ChildProcess
  /** Kills a child (default: the whole process tree). */
  killServer?: (child: ChildProcess) => void
  fetchImpl?: typeof fetch
}

export interface LlamaEndpoint {
  url: string
  apiKey: string
  backend: 'vulkan' | 'cpu'
  /** Model load time of this instance (ms). */
  loadMs: number
  /** MTP speculative decoding is active. */
  mtp: boolean
  /** `--device` it was started with (undefined: llama.cpp's choice). */
  device?: string
}

/** `p`, or a rejection as soon as `signal` aborts (`p` itself goes on). */
const untilAborted = <T>(p: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return p
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export class LlamaServer {
  private readonly o: LlamaServerOptions
  private child: ChildProcess | undefined
  private starting: Promise<LlamaEndpoint> | undefined
  private endpoint: LlamaEndpoint | undefined
  private load: AbortController | undefined
  private idleTimer: NodeJS.Timeout | undefined
  private busy = 0
  /** Somebody asked it something since it was loaded. */
  private asked = false
  /** Devices the model did not load on, and until when they are passed over. */
  private readonly avoid = new Map<string, number>()
  private mtpFailed = false
  private orphanChecked = false

  constructor(o: LlamaServerOptions) {
    this.o = o
  }

  private kill(child: ChildProcess): void {
    this.killed.add(child)
    ;(this.o.killServer ?? killTree)(child)
  }

  /** Children we stopped on purpose (any other exit is a crash). */
  private readonly killed = new WeakSet<ChildProcess>()

  /** The last unexpected exit (code/signal and stderr tail), for the next request's error. */
  lastCrash: string | undefined

  get loaded(): boolean {
    return this.endpoint !== undefined
  }

  get backend(): 'vulkan' | 'cpu' | undefined {
    return this.endpoint?.backend
  }

  /** True while a request holds the server (or one is starting it). */
  get inUse(): boolean {
    return this.busy > 0
  }

  get mtp(): boolean {
    return this.endpoint?.mtp ?? false
  }

  /**
   * Loads the model ahead of the first request (e.g. while ASR runs, or when the user opens
   * the AI panel). When nothing follows it does not stay as long as after a request.
   */
  async warm(signal?: AbortSignal): Promise<void> {
    await this.hold(signal)
    this.release()
  }

  private get pidFile(): string {
    const n = this.o.name ? `-${this.o.name}` : ''
    return path.join(this.o.runDir, `llama-server${n}.pid`)
  }

  /** Marks a request as running (no idle unload until `release`). Starts the server if needed. */
  acquire(signal?: AbortSignal): Promise<LlamaEndpoint> {
    this.asked = true
    return this.hold(signal)
  }

  private async hold(signal?: AbortSignal): Promise<LlamaEndpoint> {
    this.busy++
    clearTimeout(this.idleTimer)
    try {
      return await this.ensure(signal)
    } catch (err) {
      this.release()
      throw err
    }
  }

  /** Starts a server for a request that already holds `acquire` (after `reset`). */
  ensureFresh(signal?: AbortSignal): Promise<LlamaEndpoint> {
    return this.ensure(signal)
  }

  release(): void {
    this.busy = Math.max(0, this.busy - 1)
    if (this.busy > 0 || !this.endpoint) return
    clearTimeout(this.idleTimer)
    const ram =
      this.asked && (this.endpoint.backend === 'cpu' || this.devicePick?.gpu?.integrated === true)
    const idle = (ram ? this.o.sharedIdleMs : undefined) ?? this.o.idleMs ?? DEFAULT_IDLE_MS
    this.idleTimer = setTimeout(() => void this.stop(), idle)
    this.idleTimer.unref()
  }

  private ensure(signal?: AbortSignal): Promise<LlamaEndpoint> {
    if (this.endpoint && this.child?.exitCode === null && this.child.signalCode === null)
      return Promise.resolve(this.endpoint)
    if (!this.starting) {
      // The load belongs to the server, not to the request that happened to start it: a
      // request that gives up (its time ran out) must not throw away a half-loaded model, or
      // on a busy computer it would never finish loading. Only `stop` cancels it.
      const load = new AbortController()
      this.load = load
      const starting = this.start(load.signal).finally(() => {
        if (this.starting === starting) this.starting = undefined
        // Nobody waited for it: ready for the next request, unloaded when none comes.
        if (this.busy === 0) this.release()
      })
      starting.catch(() => undefined)
      this.starting = starting
    }
    return untilAborted(this.starting, signal)
  }

  private async start(signal?: AbortSignal): Promise<LlamaEndpoint> {
    if (!this.orphanChecked) {
      this.orphanChecked = true
      await killOrphan(this.pidFile)
    }
    if (this.o.install.device === 'cpu') return this.launchSpec(false, true, signal)
    for (;;) {
      const now = Date.now()
      for (const [id, until] of this.avoid) if (until <= now) this.avoid.delete(id)
      const pick = this.avoid.has(DEFAULT_DEVICE)
        ? { device: 'none', backend: 'cpu' as const, reason: 'the GPU failed just now' }
        : await this.choose()
      // (Nothing else to offer than what just failed: the CPU.)
      if (pick.backend === 'cpu' || this.avoid.has(pick.device ?? DEFAULT_DEVICE)) {
        this.o.log?.info({ reason: pick.reason }, 'LLM runs on the CPU')
        return this.launchSpec(false, true, signal)
      }
      // Pinned by the owner: there is nothing to fall back to.
      const only = this.o.install.device === 'gpu'
      try {
        return await this.launchSpec(true, only, signal, pick.device)
      } catch (err) {
        const key = pick.device ?? DEFAULT_DEVICE
        if (only || signal?.aborted) throw err
        this.avoid.set(key, Date.now() + AVOID_MS)
        this.o.log?.warn({ err, device: pick.device }, 'llama-server failed on this device')
      }
    }
  }

  /** The device decision of the last start (Diagnostics). */
  devicePick: LlmDevicePick | undefined

  private async choose(): Promise<LlmDevicePick> {
    const pick = this.o.pickDevice
      ? await this.o.pickDevice(this.o.install, new Set(this.avoid.keys()))
      : this.o.spawnServer
        ? { device: undefined, backend: 'default' as const, reason: 'test runtime' }
        : await llmDeviceFor(this.o.install, undefined, undefined, new Set(this.avoid.keys()))
    this.devicePick = pick
    return pick
  }

  /** Launches with MTP when the model has a head; if that instance fails, once without. */
  private async launchSpec(
    gpu: boolean,
    last: boolean,
    signal?: AbortSignal,
    device?: string,
  ): Promise<LlamaEndpoint> {
    const wantMtp = this.o.install.mtp === true && !this.mtpFailed
    try {
      return await this.launch(gpu, wantMtp, last, signal, device)
    } catch (err) {
      // Too slow with it is too slow without it: only a crash is worth another try here.
      if (!wantMtp || signal?.aborted || err instanceof NotReadyError) throw err
      this.o.log?.warn({ err }, 'llama-server failed with MTP; retrying without speculation')
      this.mtpFailed = true
      return this.launch(gpu, false, last, signal, device)
    }
  }

  private async launch(
    gpu: boolean,
    mtp: boolean,
    last: boolean,
    signal?: AbortSignal,
    device?: string,
  ): Promise<LlamaEndpoint> {
    const port = await freePort()
    const apiKey = randomBytes(18).toString('base64url')
    const args = llamaServerArgs({
      model: this.o.install.model,
      port,
      apiKey,
      gpu,
      device: gpu ? device : undefined,
      threads: this.o.threads,
      ctx: this.o.ctx ?? 8192,
      mtp,
      ...(this.o.tuning ? { tuning: this.o.tuning } : {}),
    })
    const started = performance.now()
    const child = this.o.spawnServer
      ? this.o.spawnServer(this.o.install.server, args)
      : spawn(this.o.install.server, args, {
          cwd: path.dirname(this.o.install.server),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        })
    this.child = child
    if (child.pid !== undefined && !this.o.spawnServer)
      try {
        // Someone is waiting for the answer.
        os.setPriority(child.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL)
      } catch {
        // Not permitted: normal priority.
      }
    const tail: string[] = []
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (s: string) => {
      for (const line of s.split(/\r?\n/)) {
        if (!line) continue
        tail.push(line)
        if (tail.length > 30) tail.shift()
      }
    })
    let exited = false
    child.once('exit', (code, sig) => {
      exited = true
      if (!this.killed.has(child)) {
        this.lastCrash = `exit ${code ?? sig}: ${tail.slice(-6).join(' | ')}`
        this.o.log?.warn(
          { code, signal: sig, tail: tail.slice(-12) },
          'llama-server exited unexpectedly',
        )
      }
      if (this.child === child) {
        this.child = undefined
        this.endpoint = undefined
        rmSync(this.pidFile, { force: true })
      }
    })
    if (child.pid !== undefined) {
      mkdirSync(this.o.runDir, { recursive: true })
      writeFileSync(this.pidFile, String(child.pid))
    }
    const url = `http://127.0.0.1:${port}`
    const fetchImpl = this.o.fetchImpl ?? fetch
    const deadline = Date.now() + (gpu && !last ? GPU_READY_MS : LAST_READY_MS)
    const fail = (why: string): Error => {
      this.kill(child)
      const detail = tail.filter((l) => /error|fail|unable|out of memory/i.test(l)).slice(-4)
      return new Error(`llama-server ${why}${detail.length ? `:\n${detail.join('\n')}` : ''}`)
    }
    for (;;) {
      if (signal?.aborted) {
        this.kill(child)
        throw signal.reason instanceof Error ? signal.reason : new Error('cancelled')
      }
      if (exited) throw fail(`exited during model load (${gpu ? 'GPU' : 'CPU'})`)
      if (Date.now() > deadline)
        throw new NotReadyError(fail('did not become ready in time').message)
      try {
        const res = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(2000) })
        if (res.ok) break
      } catch {
        // Not listening yet.
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    const endpoint: LlamaEndpoint = {
      url,
      apiKey,
      backend: gpu ? 'vulkan' : 'cpu',
      loadMs: Math.round(performance.now() - started),
      mtp,
      ...(gpu && device ? { device } : {}),
    }
    this.endpoint = endpoint
    this.o.log?.info(
      {
        model: path.basename(this.o.install.model),
        backend: endpoint.backend,
        device: endpoint.device,
        mtp,
        ms: endpoint.loadMs,
      },
      'LLM loaded',
    )
    return endpoint
  }

  /**
   * Drops the endpoint after a request lost its connection (the server crashed or is
   * crashing), so the next `acquire` launches a fresh one. Kills a half-dead child.
   */
  reset(): void {
    const child = this.child
    this.child = undefined
    this.endpoint = undefined
    if (child && child.exitCode === null && child.signalCode === null) this.kill(child)
  }

  /** Stops the server now (frees the model). Safe to call at any time. */
  async stop(): Promise<void> {
    clearTimeout(this.idleTimer)
    this.load?.abort(new Error('The model was unloaded'))
    this.load = undefined
    this.starting = undefined
    const child = this.child
    this.child = undefined
    this.endpoint = undefined
    this.asked = false
    if (!child) return
    const done = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve()
      else child.once('exit', () => resolve())
    })
    this.kill(child)
    await Promise.race([done, new Promise((r) => setTimeout(r, 5000))])
    rmSync(this.pidFile, { force: true })
    this.o.log?.info({}, 'LLM unloaded')
  }
}
