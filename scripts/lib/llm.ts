/**
 * Local language model for the AI assistant (highlights, copywriter, caption emphasis):
 * a pinned llama.cpp `llama-server` build plus GGUF instruction models, all SHA-256
 * verified, installed into `<data>/bin/llm-<tag>/` and `<data>/models/llm/`.
 *
 * Each pinned build gets its own folder next to the previous ones (the server picks the
 * newest, apps/server/src/ai/llm/runtime.ts), so updating never swaps DLLs under a running
 * llama-server and an older checkout keeps using `bin/llm/`.
 *
 * Choices are benchmarked on the reference host (Ryzen 7 PRO 8840U / Radeon 780M, 16 GB);
 * see apps/server/src/ai/llm/README.md. The Windows/Linux Vulkan builds also contain the
 * CPU backends (AVX2/AVX-512/Zen 4), so one download serves GPU and CPU fallback.
 */
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { windowsStartHint } from './checks.ts'
import { promisify } from 'node:util'
import { download } from './download.ts'
import { recommendLlmModel, type GpuDevice } from './hardware.ts'
import type { PinnedFile } from './manifest.ts'

const run = promisify(execFile)

export const LLAMA_CPP_TAG = 'b12830'
const GH = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}`

export interface LlamaBuild {
  platform: NodeJS.Platform
  arch: string
  asset: string
  sha256: string
  size: number
  backend: 'vulkan' | 'metal' | 'cpu'
}

/** Pinned llama.cpp builds (GitHub release asset digests). */
export const LLAMA_BUILDS: readonly LlamaBuild[] = [
  {
    platform: 'win32',
    arch: 'x64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-win-vulkan-x64.zip`,
    sha256: '933d0c91c7882bb5e3c407b486c1ec974ae893d4e6b67fd4e51d441ccd97d526',
    size: 39_354_642,
    backend: 'vulkan',
  },
  {
    platform: 'win32',
    arch: 'arm64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-win-vulkan-arm64.zip`,
    sha256: 'c1e4ee0c8686084185837f8ba5e4786b232bf299b3ad5a1cc5e5666d49e55136',
    size: 26_936_179,
    backend: 'vulkan',
  },
  {
    platform: 'linux',
    arch: 'x64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-ubuntu-vulkan-x64.tar.gz`,
    sha256: '0d4224c9a3f9dba30144b4b170f9c778250073eccf730ee509601875fba78ff0',
    size: 37_321_333,
    backend: 'vulkan',
  },
  {
    platform: 'linux',
    arch: 'arm64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-ubuntu-vulkan-arm64.tar.gz`,
    sha256: '851cfa6ef131c8217cd7433b92852488f91b72c9f0d26e1bb7fd0480dfbd7755',
    size: 30_221_709,
    backend: 'vulkan',
  },
  {
    platform: 'darwin',
    arch: 'arm64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-macos-arm64.tar.gz`,
    sha256: '9197a0fcfdd0709055dda34f1dc8269e2b8dbf0e49343ce5f36326a849ef7ccd',
    size: 16_930_557,
    backend: 'metal',
  },
  {
    platform: 'darwin',
    arch: 'x64',
    asset: `llama-${LLAMA_CPP_TAG}-bin-macos-x64.tar.gz`,
    sha256: 'e54c3d121ffa055889c73c36a27b20984388344acbfbe5e6dacd278fff9fa76c',
    size: 12_657_879,
    backend: 'cpu',
  },
]

export const llamaBuildFor = (platform: NodeJS.Platform, arch: string): LlamaBuild | undefined =>
  LLAMA_BUILDS.find((b) => b.platform === platform && b.arch === arch)

export interface LlmModel extends PinnedFile {
  license: string
  params: string
}

const HF = 'https://huggingface.co'

/**
 * Instruction models (GGUF, Apache-2.0). `id` is what `--llm-model` accepts. Pinned to the
 * repository revision so the URL can never serve different bytes than the hash.
 */
export const LLM_MODELS: readonly LlmModel[] = [
  {
    id: 'qwen3.5-4b-mtp',
    url: `${HF}/unsloth/Qwen3.5-4B-MTP-GGUF/resolve/86835bf9949e4d14d6860f7910b1340ad4f271a9/Qwen3.5-4B-Q4_K_M.gguf`,
    sha256: '3874209241c9a397e2f62cd3f70f80fd2dfbf0dfccb6838416bdb48a714e8630',
    size: 2_834_975_040,
    // Same file name upstream as the plain build: stored under its own name so neither
    // overwrites the other.
    dest: 'models/llm/Qwen3.5-4B-MTP-Q4_K_M.gguf',
    description:
      'Qwen3.5 4B Q4_K_M + MTP head — the 4B with speculative decoding, ~30 % faster (default)',
    license: 'Apache-2.0',
    params: '4.3B',
  },
  {
    id: 'qwen3.5-4b',
    url: `${HF}/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf`,
    sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
    size: 2_740_937_888,
    dest: 'models/llm/Qwen3.5-4B-Q4_K_M.gguf',
    description: 'Qwen3.5 4B Q4_K_M — the same model without the MTP head',
    license: 'Apache-2.0',
    params: '4.2B',
  },
  {
    id: 'qwen3.5-2b',
    url: `${HF}/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf`,
    sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
    size: 1_280_835_840,
    dest: 'models/llm/Qwen3.5-2B-Q4_K_M.gguf',
    description: 'Qwen3.5 2B Q4_K_M — 2× faster, weaker copy (low-RAM hosts)',
    license: 'Apache-2.0',
    params: '1.9B',
  },
  {
    id: 'qwen3.5-9b',
    url: `${HF}/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf`,
    sha256: '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8',
    size: 5_680_522_464,
    dest: 'models/llm/Qwen3.5-9B-Q4_K_M.gguf',
    description: 'Qwen3.5 9B Q4_K_M — strongest, ~2.5× slower (32 GB+ hosts / dGPU)',
    license: 'Apache-2.0',
    params: '9.0B',
  },
]

/** The model of the 16 GB shared-memory host the defaults were tuned on (and the fallback). */
export const DEFAULT_LLM_MODEL = 'qwen3.5-4b-mtp'

export interface LlmModelChoice {
  model: LlmModel
  /** What this host would get with nothing installed (`recommendLlmModel`). */
  recommended: LlmModel
  reason: string
}

const byId = (id: string): LlmModel | undefined => LLM_MODELS.find((m) => m.id === id)

/**
 * The model `pnpm bootstrap` installs: `--llm-model` when given; else the model already
 * active in default.json (a re-run never swaps a model the owner has, it only says what it
 * would recommend); else the recommendation for this host's RAM and GPUs.
 */
export const chooseLlmModel = (o: {
  requested?: string | undefined
  /** File name from `<data>/models/llm/default.json` when that file is installed. */
  active?: string | undefined
  /**
   * The active model was an earlier automatic pick (`activeModelWasAuto`): when the
   * recommendation for this host has changed since (a better default), it is replaced.
   */
  activeAuto?: boolean
  host: { totalRamBytes: number; gpus: readonly GpuDevice[] }
}): LlmModelChoice => {
  const rec = recommendLlmModel(o.host)
  const recommended = byId(rec.id) ?? byId(DEFAULT_LLM_MODEL)!
  const requested = o.requested ? byId(o.requested) : undefined
  if (requested)
    return {
      model: requested,
      recommended,
      reason:
        requested.id === recommended.id
          ? `--llm-model (also the recommendation: ${rec.reason})`
          : `--llm-model (recommended for this host: ${recommended.id} — ${rec.reason})`,
    }
  const active = o.active ? LLM_MODELS.find((m) => path.basename(m.dest) === o.active) : undefined
  if (active && active.id !== recommended.id && o.activeAuto)
    return {
      model: recommended,
      recommended,
      reason: `${rec.reason} (replaces ${active.id}, the earlier automatic choice)`,
    }
  if (active && active.id !== recommended.id)
    return {
      model: active,
      recommended,
      reason: `already installed and active; recommended for this host: ${recommended.id} (${rec.reason}) — pass --llm-model ${recommended.id} to switch`,
    }
  return { model: recommended, recommended, reason: rec.reason }
}

/** The active model and its provenance, when default.json names an installed file. */
export const readActiveModel = async (
  dataDir: string,
): Promise<{ model: string; auto?: boolean } | undefined> => {
  const dir = path.join(dataDir, 'models', 'llm')
  try {
    const { readFile } = await import('node:fs/promises')
    const j = JSON.parse(await readFile(path.join(dir, 'default.json'), 'utf8')) as {
      model?: unknown
      auto?: unknown
    }
    if (typeof j.model !== 'string' || !existsSync(path.join(dir, j.model))) return undefined
    return { model: j.model, ...(typeof j.auto === 'boolean' ? { auto: j.auto } : {}) }
  } catch {
    return undefined
  }
}

export const LLAMA_SERVER = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'

const findFile = async (dir: string, name: string): Promise<string | undefined> => {
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name === name) return path.join(entry.parentPath, entry.name)
  }
  return undefined
}

const extract = async (archive: string, dest: string): Promise<void> => {
  await mkdir(dest, { recursive: true })
  const tar =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
  await run(tar, ['-xf', archive, '-C', dest], { windowsHide: true, maxBuffer: 8 << 20 })
}

export interface InstallLlmOptions {
  dataDir: string
  force: boolean
  signal?: AbortSignal
}

/** Folder of the pinned build, relative to the data dir. */
export const llamaBinDir = (dataDir: string): string =>
  path.join(dataDir, 'bin', `llm-${LLAMA_CPP_TAG}`)

/** Installs the pinned llama.cpp build into `<data>/bin/llm-<tag>` (idempotent). */
export const installLlamaCpp = async (
  o: InstallLlmOptions,
): Promise<{ status: string; detail: string }> => {
  const build = llamaBuildFor(process.platform, process.arch)
  if (!build)
    return {
      status: 'unsupported',
      detail: `no llama.cpp build for ${process.platform}/${process.arch}`,
    }
  const binDir = llamaBinDir(o.dataDir)
  const stamp = path.join(binDir, 'VERSION.json')
  if (!o.force && existsSync(path.join(binDir, LLAMA_SERVER)) && existsSync(stamp)) {
    const { readFile } = await import('node:fs/promises')
    try {
      const info = JSON.parse(await readFile(stamp, 'utf8')) as { asset?: string }
      if (info.asset === build.asset)
        return { status: 'cached', detail: `${LLAMA_CPP_TAG} (${build.backend})` }
    } catch {
      // Re-install below.
    }
  }
  const archive = path.join(o.dataDir, 'tmp', 'downloads', build.asset)
  await download({
    url: `${GH}/${build.asset}`,
    dest: archive,
    sha256: build.sha256,
    size: build.size,
    label: `llama.cpp ${LLAMA_CPP_TAG} ${build.backend}`,
    force: o.force,
    ...(o.signal ? { signal: o.signal } : {}),
  })
  const staging = path.join(o.dataDir, 'bin', `.llm-${LLAMA_CPP_TAG}-staging`)
  await rm(staging, { recursive: true, force: true })
  await extract(archive, staging)
  const exe = await findFile(staging, LLAMA_SERVER)
  if (!exe) throw new Error(`${LLAMA_SERVER} not found in ${build.asset}`)
  const exeDir = path.dirname(exe)
  try {
    await run(exe, ['--version'], { cwd: exeDir, windowsHide: true, timeout: 30_000 })
  } catch (err) {
    await rm(staging, { recursive: true, force: true })
    throw new Error(
      `llama-server failed to start.${windowsStartHint((err as { code?: unknown }).code)}`,
      { cause: err },
    )
  }
  await writeFile(
    path.join(exeDir, 'VERSION.json'),
    `${JSON.stringify({ tag: LLAMA_CPP_TAG, asset: build.asset, sha256: build.sha256, backend: build.backend, installedAt: new Date().toISOString() }, null, 2)}\n`,
  )
  // Only this build's own folder is replaced (a forced reinstall); other builds stay.
  const old = path.join(o.dataDir, 'bin', `.llm-${LLAMA_CPP_TAG}-old`)
  await rm(old, { recursive: true, force: true })
  if (existsSync(binDir)) await rename(binDir, old)
  try {
    await rename(exeDir, binDir)
  } catch {
    await cp(exeDir, binDir, { recursive: true })
  }
  await rm(old, { recursive: true, force: true })
  await rm(staging, { recursive: true, force: true })
  await rm(archive, { force: true })
  await rm(`${archive}.sha256`, { force: true })
  return { status: 'installed', detail: `${LLAMA_CPP_TAG} (${build.backend}, ${build.asset})` }
}

/** Marks `model` as the active one (read by the server, apps/server/src/ai/llm/runtime.ts). */
export const setActiveModel = async (
  dataDir: string,
  model: LlmModel,
  auto?: boolean,
): Promise<void> => {
  const dir = path.join(dataDir, 'models', 'llm')
  await mkdir(dir, { recursive: true })
  const temporary = path.join(dir, `.default-${randomUUID()}.json`)
  try {
    await writeFile(
      temporary,
      `${JSON.stringify({ model: path.basename(model.dest), auto }, null, 2)}\n`,
    )
    await rename(temporary, path.join(dir, 'default.json'))
  } finally {
    await rm(temporary, { force: true })
  }
}
