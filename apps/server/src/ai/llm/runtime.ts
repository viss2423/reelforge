/**
 * Where the LLM runtime and models live (installed by `pnpm bootstrap`, scripts/lib/llm.ts):
 *
 *   <data>/bin/llm-b<build>/llama-server(.exe)  llama.cpp server, one folder per pinned build
 *                                               (newest wins; the legacy `bin/llm/` is the
 *                                               fallback, so an older install keeps working)
 *   <data>/models/llm/<file>.gguf               instruction model(s)
 *   <data>/models/llm/default.json              `{ "model": "<file>.gguf" }` — the active model
 *
 * A model whose file name carries `-MTP-` has a multi-token-prediction head and runs with
 * MTP speculative decoding. When default.json names the plain Qwen3.5 file and its `-MTP-`
 * sibling is installed, the sibling is used (same weights plus the draft head).
 *
 * Env: `REELFORGE_LLM_MODEL` (file name or absolute path) overrides the active model,
 * `REELFORGE_LLM_DEVICE=cpu` forces CPU inference (`gpu` forces offload, `Vulkan1` pins a
 * device; the automatic choice is devices.ts), `REELFORGE_LLM_SERVER` (absolute path)
 * overrides the runtime, `REELFORGE_LLM_SPEC=off` disables speculative decoding,
 * `REELFORGE_LLM_THREADS` sets the CPU threads, `REELFORGE_LLM_SMALL=on` sends caption emphasis to an installed Qwen3.5-2B (opt-in: its
 * A/B against the 4B did not show a clear win on this host, and it drifts languages).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { DataPaths } from '../../contracts.ts'

export const LLAMA_SERVER_EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'

/** Preference when no default.json names a model (best measured trade-off first). */
export const MODEL_PREFERENCE = [
  /qwen3\.5-4b-mtp/i,
  /qwen3\.5-4b/i,
  /gemma-4-e4b/i,
  /qwen3\.5-9b/i,
  /qwen3\.5-2b/i,
]

/** The small, fast model for index-style tasks (caption emphasis, chapter picks). */
export const SMALL_MODEL = /^qwen3\.5-2b.*\.gguf$/i

/** True for GGUFs that carry a multi-token-prediction head (`…-MTP-Q4_K_M.gguf`). */
export const hasMtpHead = (file: string): boolean => /-mtp[-_.]/i.test(path.basename(file))

export type LlmDevice = 'auto' | 'gpu' | 'cpu'

export interface LlmInstall {
  server: string
  model: string
  device: LlmDevice
  /** `REELFORGE_LLM_DEVICE=Vulkan1`: offload to exactly this device (llama.cpp name). */
  gpuDevice?: string
  /** Speculative decoding with the model's own MTP head (on when the model has one). */
  mtp?: boolean
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** Legacy (unversioned) runtime folder. */
export const llmBinDir = (paths: Pick<DataPaths, 'bin'>): string => path.join(paths.bin, 'llm')
export const llmModelDir = (paths: Pick<DataPaths, 'models'>): string =>
  path.join(paths.models, 'llm')

const BUILD_DIR = /^llm-b(\d+)$/

/**
 * Runtime folders, preferred first: `bin/llm-b<N>` by descending build number, then the
 * legacy `bin/llm`. Each pinned build installs beside the previous one, so a running server
 * never has its DLLs replaced under it and a rollback is a folder delete.
 */
export const llmServerDirs = (paths: Pick<DataPaths, 'bin'>): string[] => {
  let names: string[] = []
  try {
    names = readdirSync(paths.bin)
  } catch {
    // No bin folder yet.
  }
  const builds = names
    .map((n) => ({ n, b: BUILD_DIR.exec(n)?.[1] }))
    .filter((x): x is { n: string; b: string } => x.b !== undefined)
    .sort((a, b) => Number(b.b) - Number(a.b))
    .map((x) => path.join(paths.bin, x.n))
  return [...builds, llmBinDir(paths)]
}

/** The newest installed llama-server, or undefined. */
export const findLlamaServer = (
  paths: Pick<DataPaths, 'bin'>,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined => {
  const o = env.REELFORGE_LLM_SERVER
  if (o && path.isAbsolute(o) && isFile(o)) return o
  for (const dir of llmServerDirs(paths)) {
    const exe = path.join(dir, LLAMA_SERVER_EXE)
    if (isFile(exe)) return exe
  }
  return undefined
}

/**
 * `Qwen3.5-4B-Q4_K_M.gguf` → `Qwen3.5-4B-MTP-Q4_K_M.gguf` when that file is installed: the
 * same model plus its draft head, so an existing default.json upgrades without a rewrite.
 */
export const mtpSibling = (file: string, files: readonly string[]): string | undefined => {
  if (hasMtpHead(file)) return undefined
  const m = /^(.*?)-((?:UD-)?[IQ]\d.*\.gguf)$/i.exec(file)
  if (!m) return undefined
  const want = `${m[1]}-MTP-${m[2]}`.toLowerCase()
  return files.find((f) => f.toLowerCase() === want)
}

/** Picks the model file: env override → default.json (or its MTP sibling) → preference → name. */
export const pickModel = (
  files: readonly string[],
  configured?: string,
  envOverride?: string,
): string | undefined => {
  const ggufs = files.filter((f) => f.toLowerCase().endsWith('.gguf') && !/^mmproj/i.test(f))
  if (envOverride && ggufs.includes(envOverride)) return envOverride
  if (configured && ggufs.includes(configured)) return mtpSibling(configured, ggufs) ?? configured
  for (const re of MODEL_PREFERENCE) {
    const hit = ggufs.find((f) => re.test(f))
    if (hit) return hit
  }
  return ggufs.toSorted()[0]
}

const readConfigured = (dir: string): { model: string; auto?: boolean } | undefined => {
  try {
    const j = JSON.parse(readFileSync(path.join(dir, 'default.json'), 'utf8')) as {
      model?: unknown
      auto?: unknown
    }
    return typeof j.model === 'string'
      ? { model: j.model, ...(typeof j.auto === 'boolean' ? { auto: j.auto } : {}) }
      : undefined
  } catch {
    return undefined
  }
}

/** Resolves the installed runtime + model, or undefined when either is missing. */
export const findLlmInstall = (
  paths: Pick<DataPaths, 'bin' | 'models'>,
  env: NodeJS.ProcessEnv = process.env,
): LlmInstall | undefined => {
  const server = findLlamaServer(paths, env)
  if (!server) return undefined
  const want = env.REELFORGE_LLM_DEVICE?.trim()
  // A device name (`Vulkan1`) pins that GPU; see devices.ts for the automatic choice.
  const gpuDevice = want && /^[a-z]+\d+$/i.test(want) ? want : undefined
  const device: LlmDevice = want === 'cpu' || want === 'gpu' ? want : gpuDevice ? 'gpu' : 'auto'
  const specOff = env.REELFORGE_LLM_SPEC === 'off'
  const withModel = (model: string): LlmInstall => ({
    server,
    model,
    device,
    ...(gpuDevice ? { gpuDevice } : {}),
    mtp: !specOff && hasMtpHead(model),
  })
  const override = env.REELFORGE_LLM_MODEL
  if (override && path.isAbsolute(override) && isFile(override)) return withModel(override)
  const dir = llmModelDir(paths)
  if (!existsSync(dir)) return undefined
  const files = readdirSync(dir)
  const configured = readConfigured(dir)
  // Keep an explicitly selected file or the plain file when speculation is disabled.
  const file =
    (specOff || configured?.auto === false) &&
    !override &&
    configured &&
    files.includes(configured.model)
      ? configured.model
      : pickModel(files, configured?.model, override)
  return file ? withModel(path.join(dir, file)) : undefined
}

/**
 * The small model for simple index tasks (its own short-lived instance) when enabled with
 * `REELFORGE_LLM_SMALL=on` and installed, else undefined — callers then use the main model.
 */
export const findSmallLlmInstall = (
  paths: Pick<DataPaths, 'bin' | 'models'>,
  env: NodeJS.ProcessEnv = process.env,
): LlmInstall | undefined => {
  if (env.REELFORGE_LLM_SMALL !== 'on') return undefined
  const main = findLlmInstall(paths, env)
  if (!main) return undefined
  let files: string[]
  try {
    files = readdirSync(llmModelDir(paths))
  } catch {
    return undefined
  }
  const file = files.filter((f) => SMALL_MODEL.test(f)).toSorted()[0]
  if (!file) return undefined
  const model = path.join(llmModelDir(paths), file)
  return model === main.model ? undefined : { ...main, model, mtp: hasMtpHead(model) }
}

/** Physical cores (generation is memory bound; SMT siblings only add contention). */
export const generationThreads = (logical: number): number => Math.max(1, Math.floor(logical / 2))

/** Generation threads: `REELFORGE_LLM_THREADS` when set (benchmarks emulate a smaller CPU). */
export const llmThreads = (logical: number, env: NodeJS.ProcessEnv = process.env): number => {
  const n = Math.floor(Number(env.REELFORGE_LLM_THREADS))
  return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, logical) : generationThreads(logical)
}

/**
 * Server tuning (measured on the reference host, see README.md "Tuning").
 * - `parallel`: slots. One for interactive work (generation is memory-bandwidth bound, so a
 *   second stream mostly slows the first); more for batch work such as the trends refresh.
 * - `cacheRamMiB`: host-RAM prompt cache, so the shared system prompt / schema prefix of
 *   consecutive calls is not processed again. 0 disables it.
 * - `kvType`: KV-cache element type (q8_0 halves the cache; needs flash attention).
 * - `ubatch`: physical batch size for prompt processing.
 * - `mtpDraft`: tokens drafted per step by the model's MTP head; 0 = no speculative decoding.
 */
export interface LlmTuning {
  parallel: number
  cacheRamMiB: number
  kvType: 'f16' | 'q8_0'
  ubatch: number
  mtpDraft: number
}

export const DEFAULT_TUNING: Readonly<LlmTuning> = {
  parallel: 1,
  cacheRamMiB: 1024,
  kvType: 'q8_0',
  ubatch: 512,
  mtpDraft: 2,
}

export interface ServerArgsOptions {
  model: string
  port: number
  apiKey: string
  gpu: boolean
  /** GPU to offload to (`Vulkan0`); undefined leaves the choice to llama.cpp. */
  device?: string | undefined
  threads: number
  /** Total context (split across `parallel` slots). */
  ctx: number
  /** Use the model's MTP head for speculative decoding. */
  mtp?: boolean
  tuning?: Partial<LlmTuning>
}

/** llama-server argv for one loopback-only, reasoning-off instance. */
export const llamaServerArgs = (o: ServerArgsOptions): string[] => {
  const t: LlmTuning = { ...DEFAULT_TUNING, ...o.tuning }
  // MTP is single-slot only in llama.cpp today. A quantised V cache needs flash attention,
  // which is forced on for the GPU; the CPU path keeps f16.
  const mtp = o.mtp === true && t.mtpDraft > 0 && t.parallel === 1
  const kv = o.gpu ? t.kvType : 'f16'
  return [
    '--model',
    o.model,
    '--host',
    '127.0.0.1',
    '--port',
    String(o.port),
    '--api-key',
    o.apiKey,
    '--ctx-size',
    String(o.ctx),
    '--parallel',
    String(Math.max(1, t.parallel)),
    '--threads',
    String(o.threads),
    // Structured editing tasks gain nothing from hidden chain-of-thought; it only costs time.
    '--reasoning',
    'off',
    '--no-webui',
    '--cache-ram',
    String(Math.max(0, t.cacheRamMiB)),
    '--ubatch-size',
    String(t.ubatch),
    '--cache-type-k',
    kv,
    '--cache-type-v',
    kv,
    // Every layer on the GPU, also on an iGPU: its memory is the same RAM, so a partial
    // offload saves nothing and the CPU layers would only slow generation down.
    ...(o.gpu
      ? [
          '--n-gpu-layers',
          '999',
          '--flash-attn',
          'on',
          ...(o.device && o.device !== 'none' ? ['--device', o.device] : []),
        ]
      : ['--n-gpu-layers', '0', '--device', 'none']),
    ...(mtp ? ['--spec-type', 'draft-mtp', '--spec-draft-n-max', String(t.mtpDraft)] : []),
  ]
}
