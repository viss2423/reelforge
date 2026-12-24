/**
 * Local LLM module: `createLlm(deps)` (the LlmPort other modules use), the LLM jobs, and
 * shared instances per data directory so a model stays loaded between consecutive requests
 * and unloads when idle:
 *
 * - `sharedLlm`      interactive: the main model (MTP speculative decoding when installed),
 *                    one slot, prompt cache on. Highlights, copywriter, Auto Edit, chat.
 * - `sharedSmallLlm` the small model (Qwen3.5-2B) for index-style tasks when installed;
 *                    falls back to `sharedLlm`.
 * - `sharedBatchLlm` background batch work (the trends refresh): the main model with
 *                    several slots so independent calls decode together. It never stays
 *                    loaded next to an idle interactive instance.
 *
 * All of them take a shared lease on the iGPU (ai/gpu.ts); GPU-heavy jobs wrapped with
 * `exclusiveAi` unload them first. See README.md for models, tuning and benchmarks.
 */
import os from 'node:os'
import path from 'node:path'
import type { DataPaths, JobContext, JobDefinition, Logger } from '../../contracts.ts'
import { gpuLock } from '../gpu.ts'
import { createLlmJobs } from './jobs.ts'
import { createLlm, type ManagedLlm } from './port.ts'
import { findLlmInstall, findSmallLlmInstall } from './runtime.ts'
import type { LlmPort } from './types.ts'

export { createLlm, type LlmDeps, type ManagedLlm } from './port.ts'
export { LlmUnavailableError, type LlmPort, type LlmRequest, type LlmResult } from './types.ts'
export { createLlmJobs, type LlmResolver } from './jobs.ts'

type Paths = Pick<DataPaths, 'root' | 'bin' | 'models' | 'tmp'>

/** Idle unload of the interactive model (frees ~3 GB of memory). */
export const INTERACTIVE_IDLE_MS = 5 * 60_000
/**
 * …when it runs in ordinary RAM on a computer with plenty: loading it again is most of the
 * wait for an answer. (A discrete card's memory is always given back to other programs.)
 */
export const sharedMemoryIdleMs = (totalRam = os.totalmem()): number =>
  totalRam >= 24 * 1024 ** 3 ? 30 * 60_000 : INTERACTIVE_IDLE_MS
/** The extra instances leave sooner: they only serve bursts. */
export const SMALL_IDLE_MS = 90_000
export const BATCH_IDLE_MS = 60_000
/** Slots of the batch instance (aggregate throughput measured in README.md). */
export const BATCH_SLOTS = 4

interface Instances {
  main: ManagedLlm
  small: ManagedLlm
  batch: ManagedLlm
}

const shared = new Map<string, Instances>()

/**
 * How long background work leaves the model alone after a chat answer. Taking it over between
 * two messages makes the next one wait for a new load and for all its instructions again.
 */
export const CONVERSATION_MS = 2 * 60_000

const wait = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason as Error)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })

/** Before `self` loads, drop `other` (the other big instance) if nothing is using it. */
const yieldTo = (self: ManagedLlm, other: ManagedLlm): ManagedLlm => ({
  ...self,
  complete: async (req) => {
    if (!other.busy()) await other.unload()
    return self.complete(req)
  },
  warm: async (signal) => {
    if (!other.busy()) await other.unload()
    return self.warm(signal)
  },
})

/**
 * The interactive and batch instances of one data directory, never both loaded for nothing:
 * each unloads the other when it is idle. While the batch instance is busy (the trends run),
 * an interactive request takes its next free slot, ahead of queued batch calls, instead of
 * loading a second ~3 GB copy beside it, and a warm-up has nothing to do. (AI jobs preempt
 * the trends run anyway; this covers everything else.) Exported for tests.
 */
export const pairInstances = (
  main: ManagedLlm,
  batch: ManagedLlm,
  quiet = CONVERSATION_MS,
): { main: ManagedLlm; batch: ManagedLlm } => {
  const mainFirst = yieldTo(main, batch)
  let last = -Infinity
  const used = <T>(r: Promise<T>): Promise<T> => {
    last = Date.now()
    return r.finally(() => (last = Date.now()))
  }
  return {
    main: {
      ...mainFirst,
      complete: (req) =>
        batch.busy() && !main.busy()
          ? batch.complete({ ...req, urgent: true })
          : used(mainFirst.complete(req)),
      warm: (signal) => (batch.busy() ? Promise.resolve(false) : used(mainFirst.warm(signal))),
    },
    batch: {
      ...yieldTo(batch, main),
      complete: async (req) => {
        // (Already at work: nothing is taken from the chat.)
        while (!batch.busy()) {
          const left = last + quiet - Date.now()
          if (left > 0) {
            await wait(left, req.signal)
            continue
          }
          if (main.busy()) break
          await main.unload()
          // A message that came in while the model was going away is first again.
          if (last + quiet <= Date.now()) break
        }
        req.signal?.throwIfAborted()
        return batch.complete(req)
      },
    },
  }
}

const instancesFor = (paths: Paths, log?: Logger): Instances => {
  const key = path.resolve(paths.root)
  let i = shared.get(key)
  if (i) return i
  const base = { paths, gpu: gpuLock, ...(log ? { log } : {}) }
  // The chat reads every clip, the earlier turns and the step list at once.
  const main = createLlm({
    ...base,
    idleMs: INTERACTIVE_IDLE_MS,
    sharedIdleMs: sharedMemoryIdleMs(),
    ctx: 12_288,
  })
  const small = createLlm({
    ...base,
    name: 'small',
    idleMs: SMALL_IDLE_MS,
    install: () => findSmallLlmInstall(paths),
    // Index tasks are short: a smaller context keeps the second instance light.
    ctx: 4096,
  })
  const batch = createLlm({
    ...base,
    name: 'batch',
    idleMs: BATCH_IDLE_MS,
    tuning: { parallel: BATCH_SLOTS, mtpDraft: 0 },
    // Each slot gets ctx / slots tokens.
    ctx: 4096 * BATCH_SLOTS,
    install: () => {
      const m = findLlmInstall(paths)
      return m ? { ...m, mtp: false } : undefined
    },
  })
  const pair = pairInstances(main, batch)
  i = { main: pair.main, small, batch: pair.batch }
  shared.set(key, i)
  return i
}

/** The process-wide interactive LLM for a data directory (created on first use, lazy). */
export const sharedLlm = (paths: Paths, log?: Logger): ManagedLlm => instancesFor(paths, log).main

/** The small model when installed, else the interactive one. */
export const sharedSmallLlm = (paths: Paths, log?: Logger): ManagedLlm => {
  const i = instancesFor(paths, log)
  return findSmallLlmInstall(paths) ? i.small : i.main
}

/** The multi-slot background instance (trends refresh). */
export const sharedBatchLlm = (paths: Paths, log?: Logger): ManagedLlm =>
  instancesFor(paths, log).batch

/** Unloads every LLM instance of one data directory. */
export const unloadLlms = async (paths: Pick<DataPaths, 'root'>): Promise<void> => {
  const i = shared.get(path.resolve(paths.root))
  if (!i) return
  await Promise.all([i.main.unload(), i.small.unload(), i.batch.unload()])
}

/** Unloads every shared LLM (server shutdown). */
export const shutdownLlms = async (): Promise<void> => {
  await Promise.all(
    [...shared.values()].flatMap((i) =>
      [i.main, i.small, i.batch].map((l) => l.unload().catch(() => undefined)),
    ),
  )
}

/**
 * Loads the interactive model ahead of use (Auto Edit start, AI panel opened). Returns
 * false without loading when nothing is installed or a GPU-heavy job holds the iGPU.
 */
export const warmLlm = (paths: Paths, log?: Logger, signal?: AbortSignal): Promise<boolean> =>
  sharedLlm(paths, log).warm(signal)

/** Installed model summary for `/api/system` (no model load). */
export const llmStatus = (
  paths: Pick<DataPaths, 'bin' | 'models'>,
): {
  installed: boolean
  model: string | null
  runtime: string | null
  speculative: boolean
  smallModel: string | null
} => {
  const i = findLlmInstall(paths)
  const small = findSmallLlmInstall(paths)
  return {
    installed: i !== undefined,
    model: i ? path.basename(i.model) : null,
    runtime: i ? path.basename(path.dirname(i.server)) : null,
    speculative: i?.mtp === true,
    smallModel: small ? path.basename(small.model) : null,
  }
}

const mainFor = (ctx: JobContext): LlmPort => sharedLlm(ctx.paths, ctx.log)
const smallFor = (ctx: JobContext): LlmPort => sharedSmallLlm(ctx.paths, ctx.log)

/** The LLM jobs bound to the shared instances. */
export const llmJobs: JobDefinition[] = createLlmJobs(mainFor, smallFor)

/** Runs `fn` holding the iGPU alone, after unloading this data directory's LLMs. */
export const withExclusiveGpu = <T>(
  ctx: Pick<JobContext, 'paths' | 'signal'>,
  fn: () => Promise<T>,
): Promise<T> => gpuLock.exclusive(fn, { before: () => unloadLlms(ctx.paths), signal: ctx.signal })

/**
 * Wraps a GPU-heavy job (matting on DirectML, …) so it holds the iGPU alone: running LLM
 * requests finish first, the LLM is unloaded, and new LLM requests wait until it is done.
 */
export const exclusiveAi = (def: JobDefinition): JobDefinition => ({
  ...def,
  handler: (ctx) => withExclusiveGpu(ctx, () => def.handler(ctx)),
})
