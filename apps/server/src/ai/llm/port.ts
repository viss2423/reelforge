/**
 * `createLlm(deps)`: the LlmPort backed by a lazily started llama-server. Requests run at
 * most `tuning.parallel` at a time (one by default: two generations at once on the iGPU only
 * make both slower; batch work such as the trends refresh uses a multi-slot instance) and
 * are JSON-schema constrained when a schema is given, so the result always parses.
 */
import os from 'node:os'
import path from 'node:path'
import type { DataPaths, Logger } from '../../contracts.ts'
import type { GpuLock } from '../gpu.ts'
import { LlamaServer, type LlamaServerOptions } from './llama.ts'
import {
  DEFAULT_TUNING,
  findLlmInstall,
  llmThreads,
  type LlmInstall,
  type LlmTuning,
} from './runtime.ts'
import {
  LlmUnavailableError,
  type LlmInfo,
  type LlmPort,
  type LlmRequest,
  type LlmResult,
} from './types.ts'

export interface LlmDeps {
  paths: Pick<DataPaths, 'bin' | 'models' | 'tmp'>
  log?: Logger
  idleMs?: number
  /** Idle time on an integrated GPU or the CPU (default `idleMs`). */
  sharedIdleMs?: number
  ctx?: number
  /** Server tuning (slots, prompt cache, KV type, MTP); defaults to `DEFAULT_TUNING`. */
  tuning?: Partial<LlmTuning>
  /** Instance name (pid file) when several instances share a data directory. */
  name?: string
  /** iGPU arbitration: requests and warm-ups hold a shared lease (see ai/gpu.ts). */
  gpu?: GpuLock
  /** Overrides discovery (tests). */
  install?: LlmInstall | (() => LlmInstall | undefined)
  /** Test seams. */
  spawnServer?: LlamaServerOptions['spawnServer']
  killServer?: LlamaServerOptions['killServer']
  pickDevice?: LlamaServerOptions['pickDevice']
  fetchImpl?: typeof fetch
}

/** Shape of llama-server's OpenAI-compatible chat completion response (fields we use). */
interface ChatResponse {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  timings?: {
    prompt_n?: number
    prompt_per_second?: number
    predicted_n?: number
    predicted_per_second?: number
  }
}

/**
 * Appended to the system prompt of every structured (JSON Schema) call. llama.cpp's schema
 * grammar allows whitespace between tokens and, left alone, the model pretty-prints: the
 * indentation and line breaks were ~40 % of its output tokens. Asked for minified JSON it
 * writes the same values in 20–60 % fewer tokens. (Forbidding whitespace in the grammar
 * instead pushes the model off its preferred tokens: slow sampling and degenerate output.)
 */
export const COMPACT_JSON_HINT =
  'Format the JSON minified on one line, without indentation or line breaks. ' +
  'This changes only the formatting: write the values exactly as you otherwise would.'

/** Compact JSON output is on unless `REELFORGE_LLM_COMPACT=off` (for A/B benchmarks). */
export const compactJsonEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.REELFORGE_LLM_COMPACT !== 'off'

/** The system prompt sent: the caller's, plus the compact-JSON hint on structured calls. */
export const systemPrompt = (
  req: Pick<LlmRequest, 'system' | 'schema'>,
  compact = compactJsonEnabled(),
): string | undefined => {
  if (!req.schema || !compact) return req.system
  return req.system ? `${req.system.trimEnd()}\n${COMPACT_JSON_HINT}` : COMPACT_JSON_HINT
}

/** Builds the chat-completions body (exported for tests). */
export const chatBody = (
  req: LlmRequest,
  compact = compactJsonEnabled(),
): Record<string, unknown> => {
  const system = systemPrompt(req, compact)
  return {
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: req.prompt },
    ],
    max_tokens: req.maxTokens ?? 512,
    temperature: req.temperature ?? 0.2,
    top_p: 0.9,
    stream: false,
    ...(req.schema
      ? {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'output', strict: true, schema: req.schema },
          },
        }
      : {}),
  }
}

/** Parses model output as JSON, tolerating stray code fences (constrained output has none). */
export const parseJsonOutput = (text: string): unknown => {
  const t = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim()
  return JSON.parse(t)
}

/** A counting semaphore: `run` executes at most `n` callbacks at once, FIFO (`urgent` first). */
export const createSemaphore = (n: number) => {
  let active = 0
  const waiting: Array<() => void> = []
  const limit = Math.max(1, Math.floor(n))
  return {
    async run<T>(fn: () => Promise<T>, urgent = false): Promise<T> {
      if (active >= limit)
        await new Promise<void>((r) => (urgent ? waiting.unshift(r) : waiting.push(r)))
      else active++
      try {
        return await fn()
      } finally {
        const next = waiting.shift()
        if (next) next()
        else active--
      }
    },
  }
}

/** A promise-chain mutex: `run` executes callbacks strictly one after another. */
export const createMutex = () => createSemaphore(1)

export interface ManagedLlm extends LlmPort {
  info(): Promise<LlmInfo | undefined>
  unload(): Promise<void>
  /** Loads the model now (no-op without an install); resolves when it is ready. */
  warm(signal?: AbortSignal): Promise<boolean>
  /** True while a request runs or the model is loading for one. */
  busy(): boolean
}

export const createLlm = (deps: LlmDeps): ManagedLlm => {
  const resolve = (): LlmInstall | undefined =>
    typeof deps.install === 'function'
      ? deps.install()
      : (deps.install ?? findLlmInstall(deps.paths))
  const fetchImpl = deps.fetchImpl ?? fetch
  const tuning: LlmTuning = { ...DEFAULT_TUNING, ...deps.tuning }
  const slots = createSemaphore(tuning.parallel)
  const onGpu = <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
    deps.gpu ? deps.gpu.shared(fn, signal) : fn()
  let server: LlamaServer | undefined
  let serverFor: string | undefined

  const getServer = (install: LlmInstall): LlamaServer => {
    const key = `${install.server}|${install.model}|${install.device}|${install.gpuDevice ?? ''}`
    if (!server || serverFor !== key) {
      void server?.stop()
      server = new LlamaServer({
        install,
        runDir: path.join(deps.paths.tmp, 'llm'),
        threads: llmThreads(os.availableParallelism()),
        tuning,
        ...(deps.name ? { name: deps.name } : {}),
        ...(deps.ctx ? { ctx: deps.ctx } : {}),
        ...(deps.idleMs !== undefined ? { idleMs: deps.idleMs } : {}),
        ...(deps.sharedIdleMs !== undefined ? { sharedIdleMs: deps.sharedIdleMs } : {}),
        ...(deps.log ? { log: deps.log } : {}),
        ...(deps.spawnServer ? { spawnServer: deps.spawnServer } : {}),
        ...(deps.killServer ? { killServer: deps.killServer } : {}),
        ...(deps.pickDevice ? { pickDevice: deps.pickDevice } : {}),
        fetchImpl,
      })
      serverFor = key
    }
    return server
  }

  const complete = async (req: LlmRequest): Promise<LlmResult> => {
    const install = resolve()
    if (!install) throw new LlmUnavailableError()
    return slots.run(
      () =>
        onGpu(async () => {
          req.signal?.throwIfAborted()
          const started = performance.now()
          const srv = getServer(install)
          const ep = await srv.acquire(req.signal)
          try {
            const post = (e: { url: string; apiKey: string }) =>
              fetchImpl(`${e.url}/v1/chat/completions`, {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  authorization: `Bearer ${e.apiKey}`,
                },
                body: JSON.stringify(chatBody(req)),
                ...(req.signal ? { signal: req.signal } : {}),
              })
            let res: Response
            try {
              res = await post(ep)
            } catch (err) {
              // The connection dropped (llama-server crashed, e.g. the iGPU ran out of memory
              // under load): relaunch once and retry; cancellations are not retried.
              if (req.signal?.aborted || !(err instanceof TypeError)) throw err
              // Five minutes without an answer: too slow, not broken. Once more would be as slow.
              if ((err.cause as { code?: string } | undefined)?.code === 'UND_ERR_HEADERS_TIMEOUT')
                throw new Error('The local AI took too long to answer', { cause: err })
              deps.log?.warn({ err, crash: srv.lastCrash }, 'LLM connection lost; relaunching once')
              srv.reset()
              try {
                res = await post(await srv.ensureFresh(req.signal))
              } catch (again) {
                if (req.signal?.aborted) throw again
                throw new Error(
                  `The local AI stopped unexpectedly${srv.lastCrash ? ` (${srv.lastCrash})` : ''}`,
                  { cause: again },
                )
              }
            }
            if (!res.ok) {
              const detail = (await res.text().catch(() => '')).slice(0, 300)
              throw new Error(
                `LLM request failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
              )
            }
            const body = (await res.json()) as ChatResponse
            const text = body.choices?.[0]?.message?.content ?? ''
            const t = body.timings ?? {}
            const result: LlmResult = {
              text,
              tokensPerSecond: Math.round((t.predicted_per_second ?? 0) * 10) / 10,
              promptTokensPerSecond: Math.round((t.prompt_per_second ?? 0) * 10) / 10,
              promptTokens: t.prompt_n ?? body.usage?.prompt_tokens ?? 0,
              completionTokens: t.predicted_n ?? body.usage?.completion_tokens ?? 0,
              ms: Math.round(performance.now() - started),
            }
            if (req.schema) {
              try {
                result.json = parseJsonOutput(text)
              } catch (err) {
                const cut = body.choices?.[0]?.finish_reason === 'length'
                throw new Error(
                  cut
                    ? 'The AI answer was cut off (too long) — try a shorter video'
                    : 'The AI returned malformed output',
                  { cause: err },
                )
              }
            }
            return result
          } finally {
            srv.release()
          }
        }, req.signal),
      req.urgent === true,
    )
  }

  return {
    available: () => Promise.resolve(resolve() !== undefined),
    warm: async (signal) => {
      const install = resolve()
      // Never load while a GPU-heavy job (whisper on the GPU, matting) holds or wants the iGPU.
      if (!install || deps.gpu?.contended) return false
      await onGpu(() => getServer(install).warm(signal), signal)
      return true
    },
    busy: () => server?.inUse ?? false,
    complete,
    info: () => {
      const install = resolve()
      if (!install) return Promise.resolve(undefined)
      return Promise.resolve({
        model: path.basename(install.model),
        backend: server?.backend ?? (install.device === 'cpu' ? 'cpu' : 'vulkan'),
        loaded: server?.loaded ?? false,
        speculative: server?.loaded ? server.mtp : install.mtp === true,
      })
    },
    unload: async () => {
      await server?.stop()
    },
  }
}
