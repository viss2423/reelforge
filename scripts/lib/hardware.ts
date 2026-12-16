/**
 * Host hardware profile and the choices that depend on it, shared by the bootstrap
 * (scripts/setup.mjs: which LLM to download) and the server (apps/server/src/ai/llm: which
 * device llama-server offloads to; Settings → Diagnostics "Host profile").
 *
 * GPUs come from the installed llama.cpp build itself (`llama-server --list-devices
 * --verbose`): the same Vulkan view the LLM will use, with each device's memory and whether
 * it is integrated (`uma: 1`, memory shared with the CPU). That works the same for NVIDIA,
 * AMD and Intel on Windows and Linux without vendor tools.
 *
 * Everything but `probeLlamaDevices` is pure (no I/O), so it is tested with simulated hosts.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'other'

export interface GpuDevice {
  /** llama.cpp device name for `--device` (`Vulkan0`, `MTL0`, …). */
  id: string
  name: string
  vendor: GpuVendor
  /** Integrated GPU sharing system RAM (Vulkan `uma: 1`; Apple silicon). */
  integrated: boolean
  /** Memory the backend reports for the device (for an iGPU: what it may address). */
  totalMiB: number
  freeMiB: number
  /** Half-precision support (`fp16: 1`); undefined when the backend did not say. */
  fp16?: boolean
}

export const MiB = 1024 ** 2
export const GiB = 1024 ** 3

export const vendorOf = (name: string): GpuVendor =>
  /nvidia|geforce|quadro|tesla|\brtx\b/i.test(name)
    ? 'nvidia'
    : /\bamd\b|radeon|\bati\b/i.test(name)
      ? 'amd'
      : /intel|iris|\barc\b|uhd graphics/i.test(name)
        ? 'intel'
        : /apple|\bm\d\b/i.test(name)
          ? 'apple'
          : 'other'

/**
 * Integrated GPUs by name, for listings without the backend's `uma` flag: AMD APUs
 * ("AMD Radeon(TM) Graphics", "Radeon 780M/890M/8060S Graphics", Vega 8), Intel iGPUs
 * ("Iris Xe", "UHD Graphics", "Arc(TM) Graphics" without a model number).
 */
export const looksIntegrated = (name: string): boolean =>
  /radeon\(tm\) graphics|radeon \d{3,4}[ms] graphics|\bvega \d+\b|iris|uhd graphics|\bhd graphics|intel\(r\) graphics|arc\(tm\) graphics$/i.test(
    name,
  ) && !/\b(rx|pro w)\s?\d/i.test(name)

/** Software rasterisers some drivers expose as a Vulkan device: never worth offloading to. */
const SOFTWARE = /llvmpipe|swiftshader|lavapipe|basic render/i

/**
 * Parses `llama-bench --list-devices` (or the plainer `llama-server --list-devices`):
 *
 *     ggml_vulkan: 1 = AMD Radeon 780M Graphics (AMD proprietary driver) | uma: 1 | … | fp16: 1 | …
 *     Available devices:
 *       Vulkan0: AMD Radeon 780M Graphics (8192 MiB, 7900 MiB free)
 *
 * The `ggml_vulkan:` lines carry the integrated flag; without them (non-verbose output) a
 * device is integrated only when its backend is Metal (Apple silicon).
 */
export const parseLlamaDevices = (text: string): GpuDevice[] => {
  const vk = new Map<number, { uma: boolean; fp16?: boolean }>()
  for (const line of text.split(/\r?\n/)) {
    const m = /ggml_vulkan:\s*(\d+)\s*=\s*.*?\|\s*uma:\s*([01])\b(.*)$/.exec(line)
    if (!m) continue
    const fp16 = /\bfp16:\s*([01])\b/.exec(m[3] ?? '')?.[1]
    vk.set(Number(m[1]), { uma: m[2] === '1', ...(fp16 ? { fp16: fp16 === '1' } : {}) })
  }
  const out: GpuDevice[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s+([A-Za-z]+)(\d+):\s+(.+?)\s+\((\d+) MiB,\s*(\d+) MiB free\)\s*$/.exec(line)
    if (!m) continue
    const [, backend = '', idx = '0', name = '', total = '0', free = '0'] = m
    if (SOFTWARE.test(name)) continue
    const flags = /^vulkan$/i.test(backend) ? vk.get(Number(idx)) : undefined
    out.push({
      id: `${backend}${idx}`,
      name,
      vendor: vendorOf(name),
      integrated: flags?.uma ?? (/^mtl$/i.test(backend) || looksIntegrated(name)),
      totalMiB: Number(total),
      freeMiB: Number(free),
      ...(flags?.fp16 !== undefined ? { fp16: flags.fp16 } : {}),
    })
  }
  return out
}

/** `<data>/host-profile.json`: what `pnpm bootstrap` found and chose (read by Diagnostics). */
export const HOST_PROFILE_FILE = 'host-profile.json'

export interface SetupHostProfile {
  updatedAt: string
  platform: string
  arch: string
  cpu: string
  cpuThreads: number
  ramBytes: number
  ramGb: number
  /** null: the device list could not be read (llama.cpp not installed or not runnable). */
  gpus: GpuDevice[] | null
  whisper?: { build: string; reason: string }
  llm?: {
    model: string
    file: string
    recommended: string
    reason: string
    /**
     * Picked automatically (no `--llm-model`): an update that changes the recommendation for
     * this host replaces it (`chooseLlmModel`'s `activeAuto`). Absent in older profiles.
     */
    auto?: boolean
  }
}

/**
 * Whether the active model file was bootstrap's own pick rather than the owner's: the
 * profile says so (`auto`), or (older profiles) recorded it with the host's recommendation
 * as the reason. "--llm-model …" and "already installed …" (kept as found) are the owner's.
 */
export const activeModelWasAuto = (
  llm: SetupHostProfile['llm'] | undefined,
  activeFile: string | undefined,
): boolean => {
  if (!llm || !activeFile || llm.file !== activeFile) return false
  if (llm.auto !== undefined) return llm.auto
  return llm.model === llm.recommended && !/^(--llm-model|already installed)/.test(llm.reason)
}

/** Marketed RAM sizes: `os.totalmem()` reports what is left after firmware/iGPU reservations. */
const RAM_SIZES = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512]

/**
 * Nominal RAM in GB from the usable amount: a "16 GB" laptop whose iGPU reserves part of it
 * reports ~14.7 GB (13.7 GiB) → 16. Rounds up to the next common size.
 */
export const nominalRamGb = (usableBytes: number): number => {
  const gib = usableBytes / GiB
  return RAM_SIZES.find((s) => gib <= s) ?? Math.ceil(gib)
}

/** Discrete GPUs, most memory first. */
export const discreteGpus = (gpus: readonly GpuDevice[]): GpuDevice[] =>
  gpus.filter((g) => !g.integrated).toSorted((a, b) => b.totalMiB - a.totalMiB)

export const integratedGpus = (gpus: readonly GpuDevice[]): GpuDevice[] =>
  gpus.filter((g) => g.integrated).toSorted((a, b) => b.totalMiB - a.totalMiB)

/** A card sold as "8 GB" reports 7.7–8 GiB to Vulkan (the driver keeps some back). */
export const DGPU_9B_MIN_MIB = 7_680
/** Hosts with at least this much (nominal) RAM run the 9B without a big GPU. */
export const RAM_9B_MIN_GB = 32
/** At or below this the 2B is the only model that leaves room for the editor and FFmpeg. */
export const RAM_2B_MAX_GB = 8

export interface ModelRecommendation {
  /** An id of scripts/lib/llm.ts LLM_MODELS. */
  id: 'qwen3.5-9b' | 'qwen3.5-4b-mtp' | 'qwen3.5-2b'
  reason: string
}

const gb = (mib: number): string => `${Math.round((mib / 1024) * 10) / 10} GB`

/**
 * The assistant model for a host (see apps/server/src/ai/llm/README.md for the measurements):
 * - Qwen3.5-9B only with a discrete GPU of ≥ 8 GB, or ≥ 32 GB of RAM;
 * - Qwen3.5-2B on ≤ 8 GB hosts;
 * - otherwise Qwen3.5-4B with its MTP head (the 16 GB shared-memory iGPU laptop the defaults
 *   were tuned on: ~4 GB peak leaves room for the editor, FFmpeg and whisper).
 */
export const recommendLlmModel = (host: {
  totalRamBytes: number
  gpus: readonly GpuDevice[]
}): ModelRecommendation => {
  const ram = nominalRamGb(host.totalRamBytes)
  const dgpu = discreteGpus(host.gpus)[0]
  const igpu = integratedGpus(host.gpus)[0]
  if (dgpu && dgpu.totalMiB >= DGPU_9B_MIN_MIB)
    return {
      id: 'qwen3.5-9b',
      reason: `discrete GPU with ${gb(dgpu.totalMiB)} (${dgpu.name}) holds the 9B model`,
    }
  if (ram >= RAM_9B_MIN_GB)
    return { id: 'qwen3.5-9b', reason: `${ram} GB RAM leaves room for the 9B model` }
  if (ram <= RAM_2B_MAX_GB)
    return {
      id: 'qwen3.5-2b',
      reason: `${ram} GB RAM: the 2B model keeps room for the editor and FFmpeg`,
    }
  const shared = !dgpu && igpu ? ` shared with the integrated GPU (${igpu.name})` : ''
  return {
    id: 'qwen3.5-4b-mtp',
    reason: `${ram} GB RAM${shared}: the 4B model (~4 GB) leaves room for the editor, FFmpeg and speech models; the 9B needs a ≥ 8 GB discrete GPU or ≥ 32 GB RAM`,
  }
}

export interface LlmDevicePick {
  /**
   * `--device` value: a GPU id, `none` for the CPU, or undefined to leave the choice to
   * llama.cpp (the device list was unavailable).
   */
  device: string | undefined
  backend: 'gpu' | 'cpu' | 'default'
  reason: string
  gpu?: GpuDevice
}

/**
 * Room needed beside the weights: KV cache (q8_0, 8k context — small for Qwen3.5's hybrid
 * attention), compute buffers and the driver's own share.
 */
export const LLM_OVERHEAD_BYTES = 1 * GiB

/**
 * Where llama-server should run a model of `modelBytes`:
 * 1. the discrete GPU with the most memory that holds the whole model (an NVIDIA/AMD card
 *    beats the iGPU next to it; llama.cpp's own default would also skip the iGPU then, but
 *    naming the device keeps the choice visible and stable);
 * 2. otherwise an integrated GPU with fp16 that can address the model: on a UMA iGPU the
 *    weights sit in the same RAM either way, and the GPU processes prompts several times
 *    faster than the CPU (Radeon 780M: 155–165 vs 47 tok/s, README.md);
 * 3. otherwise the CPU.
 * Total memory is compared here; what another program holds right now is in `taken`: those
 * devices are passed over while there is another one. An integrated GPU may
 * report only its firmware carve-out (e.g. 512 MB) although the driver lets it map up to
 * half of system RAM as shared GPU memory (WDDM; amdgpu GTT), so it is measured against the
 * larger of the two.
 */
export const pickLlmDevice = (
  gpus: readonly GpuDevice[] | undefined,
  modelBytes: number,
  systemRamBytes = 0,
  taken: ReadonlySet<string> = new Set(),
): LlmDevicePick => {
  if (gpus === undefined)
    return { device: undefined, backend: 'default', reason: 'device list unavailable' }
  const need = modelBytes + LLM_OVERHEAD_BYTES
  const capacity = (g: GpuDevice): number =>
    g.integrated ? Math.max(g.totalMiB * MiB, systemRamBytes / 2) : g.totalMiB * MiB
  const fits = (g: GpuDevice): boolean => capacity(g) >= need
  const dgpu = discreteGpus(gpus)
  const bestD = dgpu.find((g) => fits(g) && !taken.has(g.id))
  if (bestD)
    return {
      device: bestD.id,
      backend: 'gpu',
      gpu: bestD,
      reason: `discrete GPU, ${gb(bestD.totalMiB)}${gpus.length > 1 ? `, preferred over ${gpus.length - 1} other device${gpus.length > 2 ? 's' : ''}` : ''}`,
    }
  const igpu = integratedGpus(gpus).find((g) => g.fp16 !== false && fits(g) && !taken.has(g.id))
  if (igpu)
    return {
      device: igpu.id,
      backend: 'gpu',
      gpu: igpu,
      reason: `integrated GPU (shared memory, ${gb(capacity(igpu) / MiB)} usable)${dgpu.some((g) => taken.has(g.id)) ? '; the discrete GPU is in use by another program' : dgpu.length ? '; the discrete GPU has too little memory for this model' : ''}`,
    }
  if (gpus.length === 0) return { device: 'none', backend: 'cpu', reason: 'no GPU found' }
  if (gpus.some((g) => fits(g) && taken.has(g.id)))
    return { device: 'none', backend: 'cpu', reason: 'every GPU is in use or failed just now' }
  const g = gpus[0]!
  return {
    device: 'none',
    backend: 'cpu',
    reason:
      g.integrated && g.fp16 === false
        ? `${g.name} has no fp16 support`
        : `no GPU can hold the model (${gb(need / MiB)} needed, largest ${gb(Math.max(...gpus.map(capacity)) / MiB)})`,
  }
}

/** What other programs leave of an NVIDIA card right now. */
export interface NvidiaLoad {
  name: string
  freeMiB: number
  /** Share of the time the card was working, 0..100. */
  busy: number
}

/** Parses `nvidia-smi --query-gpu=name,memory.free,utilization.gpu --format=csv,noheader,nounits`. */
export const parseNvidiaLoad = (text: string): NvidiaLoad[] =>
  text.split(/\r?\n/).flatMap((line) => {
    const m = /^(.+?),\s*(\d+),\s*(\d+|\[?N\/A\]?)\s*$/i.exec(line.trim())
    return m ? [{ name: m[1]!, freeMiB: Number(m[2]), busy: Number(m[3]) || 0 }] : []
  })

/**
 * The cards as the driver sees them now. Vulkan's own "free" figure leaves out what other
 * programs hold (7.1 GB "free" on a card with 2.7 GB left), so it cannot be used for this.
 */
export const probeNvidiaLoad = (timeoutMs = 4_000): Promise<NvidiaLoad[]> =>
  new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=name,memory.free,utilization.gpu', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout) => resolve(err ? [] : parseNvidiaLoad(String(stdout))),
    )
  })

/** Discrete cards without room for `modelBytes` next to what is running on them now. */
export const takenGpus = (
  gpus: readonly GpuDevice[],
  load: readonly NvidiaLoad[],
  modelBytes: number,
): Set<string> => {
  const need = (modelBytes + LLM_OVERHEAD_BYTES) / MiB
  return new Set(
    gpus
      .filter((g) => {
        const now = g.integrated ? undefined : load.find((l) => l.name === g.name)
        return now !== undefined && now.freeMiB < need
      })
      .map((g) => g.id),
  )
}

const run = (exe: string, timeoutMs: number): Promise<string | undefined> =>
  new Promise((resolve) => {
    execFile(
      exe,
      ['--list-devices'],
      { cwd: path.dirname(exe), windowsHide: true, timeout: timeoutMs, maxBuffer: 4 << 20 },
      (err, stdout, stderr) => {
        const text = `${String(stdout)}
${String(stderr)}`
        resolve(err && !/Available devices/.test(text) ? undefined : text)
      },
    )
  })

/**
 * The GPUs of the llama.cpp build next to `serverExe`; undefined when it cannot run (not
 * installed, blocked by policy, broken Vulkan loader). `llama-bench --list-devices` is
 * asked first because it also prints the backend's `ggml_vulkan: N = … | uma: 1 |` lines
 * (llama-server's listing has only names and memory, even with --verbose: checked on
 * b12830); the server listing is the fallback, classified by name.
 */
export const probeLlamaDevices = async (
  serverExe: string,
  timeoutMs = 20_000,
): Promise<GpuDevice[] | undefined> => {
  const ext = path.extname(serverExe)
  const bench = path.join(path.dirname(serverExe), `llama-bench${ext}`)
  const text =
    (existsSync(bench) ? await run(bench, timeoutMs) : undefined) ??
    (await run(serverExe, timeoutMs))
  return text === undefined ? undefined : parseLlamaDevices(text)
}
