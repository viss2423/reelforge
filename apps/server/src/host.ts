/**
 * Host profile for Settings → Diagnostics: the hardware this server runs on and, per area,
 * which backend/encoder was chosen and why — so the owner of a new machine (e.g. a 16 GB
 * Radeon 780M laptop) can see what runs where without reading logs.
 *
 * Sources: the toolchain detected at startup (verified encoders, hardware decode), the LLM
 * device choice (ai/llm/devices.ts, probing the installed llama-server), the installed
 * speech models, and `<data>/host-profile.json` written by `pnpm bootstrap` (why it picked
 * the whisper.cpp build and the LLM).
 */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  HOST_PROFILE_FILE,
  nominalRamGb,
  recommendLlmModel,
  type GpuDevice,
  type SetupHostProfile,
} from '../../../scripts/lib/hardware.ts'
import type { DataPaths, Toolchain } from './contracts.ts'
import { llamaDevices, llmDeviceFor, type LlmDevicePick } from './ai/llm/devices.ts'
import { INTERACTIVE_IDLE_MS } from './ai/llm/index.ts'
import { findLlmInstall, type LlmInstall } from './ai/llm/runtime.ts'
import { defaultShotProvider } from './ai/shots/transnet.ts'
import { hybridUnavailable } from './ai/transcribe/index.ts'
import { findParakeet } from './ai/transcribe/parakeet.ts'
import { activeHwDecode, hwDecodeDisabled } from './media/hwdecode.ts'

export interface HostChoice {
  /** What is being decided ("AI model", "Video encoding", …). */
  area: string
  /** What was chosen. */
  choice: string
  /** Why, in one line. */
  why: string
  /** The choice is a fallback or a poor fit for this host. */
  warn?: boolean
}

export interface HostProfile {
  ram: { total: number; nominalGb: number }
  /** GPUs as llama.cpp sees them; null when unknown (no runtime installed). */
  gpus: GpuDevice[] | null
  choices: HostChoice[]
  /** When `pnpm bootstrap` last recorded its choices (null: never on this data dir). */
  setupAt: string | null
}

export interface HostProfileDeps {
  paths: Pick<DataPaths, 'root' | 'bin' | 'models'>
  tools: Pick<Toolchain, 'ffmpeg' | 'hwEncoders' | 'swEncoders' | 'whisper' | 'hwDecode'> & {
    hwDecodeNote?: string
  }
  /** Queue limit of the `gpu-encode` class (GPU_ENCODE_CONCURRENCY). */
  gpuEncodeConcurrency: number
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  totalRam?: number
  /** Test seams. */
  listDevices?: (server: string) => Promise<GpuDevice[] | undefined>
  hybridBlocker?: () => Promise<string | undefined>
}

export const readSetupProfile = (root: string): Partial<SetupHostProfile> | undefined => {
  try {
    return JSON.parse(
      readFileSync(path.join(root, HOST_PROFILE_FILE), 'utf8'),
    ) as Partial<SetupHostProfile>
  } catch {
    return undefined
  }
}

const readWhisperBuild = (exe: string | undefined): string | undefined => {
  if (!exe) return undefined
  try {
    const v = JSON.parse(readFileSync(path.join(path.dirname(exe), 'VERSION.json'), 'utf8')) as {
      build?: unknown
    }
    return typeof v.build === 'string' ? v.build : undefined
  } catch {
    return undefined
  }
}

const FAMILY: ReadonlyArray<[RegExp, string]> = [
  [/_amf$/, 'AMD AMF'],
  [/_nvenc$/, 'NVIDIA NVENC'],
  [/_qsv$/, 'Intel Quick Sync'],
  [/_videotoolbox$/, 'VideoToolbox'],
  [/_vaapi$/, 'VA-API'],
]

const gb = (mib: number): string => `${Math.round((mib / 1024) * 10) / 10} GB`

export const describeGpu = (g: GpuDevice): string =>
  `${g.name} (${g.integrated ? 'integrated, shared memory' : `discrete, ${gb(g.totalMiB)}`})`

const modelId = (file: string): string =>
  file
    .replace(/\.gguf$/i, '')
    .replace(/-Q\d.*$/i, '')
    .toLowerCase()

const llmChoices = async (
  d: HostProfileDeps,
  setup: Partial<SetupHostProfile> | undefined,
  ramGb: number,
  gpus: GpuDevice[] | undefined,
): Promise<HostChoice[]> => {
  const install: LlmInstall | undefined = findLlmInstall(d.paths, d.env ?? process.env)
  if (!install)
    return [
      {
        area: 'AI model',
        choice: 'Not installed',
        why: 'run pnpm bootstrap (picks the model for this host)',
        warn: true,
      },
    ]
  const file = path.basename(install.model)
  const rec = recommendLlmModel({ totalRamBytes: d.totalRam ?? os.totalmem(), gpus: gpus ?? [] })
  const id = modelId(file)
  const fits = id.startsWith(rec.id.replace(/-mtp$/, ''))
  const fromSetup = setup?.llm?.file === file ? setup.llm.reason : undefined
  const tooBig = /9b/.test(id) && rec.id !== 'qwen3.5-9b'
  const out: HostChoice[] = [
    {
      area: 'AI model',
      choice: `${file.replace(/\.gguf$/i, '')}${install.mtp ? ' · fast decoding (MTP)' : ''}`,
      why: tooBig
        ? `larger than this host should run (${ramGb} GB RAM, no ≥ 8 GB discrete GPU): expect slow answers and memory pressure — recommended: ${rec.id}`
        : (fromSetup ?? (fits ? rec.reason : `chosen by the owner; recommended here: ${rec.id}`)),
      ...(tooBig ? { warn: true } : {}),
    },
  ]
  const pick: LlmDevicePick = await llmDeviceFor(
    install,
    d.listDevices ?? llamaDevices,
    d.totalRam ?? os.totalmem(),
  )
  const where =
    pick.backend === 'cpu'
      ? 'CPU'
      : pick.gpu
        ? `${pick.gpu.name} (${pick.device})`
        : pick.device
          ? pick.device
          : 'GPU chosen by llama.cpp'
  const idle = `${Math.round(INTERACTIVE_IDLE_MS / 60_000)} min`
  out.push({
    area: 'AI model runs on',
    choice: where,
    why: `${pick.reason}; all layers offloaded, unloaded after ${idle} idle and before GPU-heavy jobs (matting, whisper on the GPU)`,
    ...(pick.backend === 'cpu' && install.device !== 'cpu' ? { warn: true } : {}),
  })
  return out
}

const speechChoices = async (
  d: HostProfileDeps,
  setup: Partial<SetupHostProfile> | undefined,
): Promise<HostChoice[]> => {
  const out: HostChoice[] = []
  if (findParakeet(d.paths.models))
    out.push({
      area: 'Speech recognition',
      choice: 'Parakeet v3 on the CPU',
      why: 'default for its 25 European languages; leaves the GPU and its shared memory to the AI model',
    })
  const blocker = await (
    d.hybridBlocker ?? (() => hybridUnavailable(d.tools.ffmpeg, d.paths.models))
  )()
  const build = readWhisperBuild(d.tools.whisper)
  const buildWhy =
    setup?.whisper && setup.whisper.build === build
      ? `; whisper.cpp build: ${setup.whisper.reason}`
      : build
        ? `; whisper.cpp build: ${build}`
        : ''
  if (!d.tools.whisper && blocker !== undefined)
    out.push({
      area: out.length ? 'Other languages' : 'Speech recognition',
      choice: 'Not installed',
      why: 'run pnpm bootstrap',
      warn: true,
    })
  else
    out.push({
      area: out.length ? 'Other languages' : 'Speech recognition',
      choice:
        blocker === undefined
          ? 'whisper on the GPU (FFmpeg filter) + word timing on the CPU'
          : `whisper-cli on the ${build === 'cuda' ? 'NVIDIA GPU (CUDA)' : 'CPU'}`,
      why:
        (blocker === undefined
          ? 'FFmpeg has the whisper filter (Vulkan); the AI model is unloaded while it runs'
          : blocker) + buildWhy,
    })
  return out
}

const videoChoices = (d: HostProfileDeps): HostChoice[] => {
  const hw = Object.entries(d.tools.hwEncoders).filter(
    (e): e is [string, string] => typeof e[1] === 'string',
  )
  const families = [
    ...new Set(hw.map(([, enc]) => FAMILY.find(([re]) => re.test(enc))?.[1] ?? enc)),
  ]
  const decode = activeHwDecode(d.tools.hwDecode)
  return [
    hw.length
      ? {
          area: 'Video encoding',
          choice: `${families.join(', ')} (${hw.map(([, e]) => e).join(', ')})`,
          why: `passed a test encode at startup; ${d.gpuEncodeConcurrency} GPU export${d.gpuEncodeConcurrency === 1 ? '' : 's'} at a time (GPU_ENCODE_CONCURRENCY)`,
        }
      : {
          area: 'Video encoding',
          choice: `CPU (${Object.values(d.tools.swEncoders ?? { h264: 'libx264' }).join(', ')})`,
          why: 'no hardware encoder passed the test encode at startup',
          warn: true,
        },
    {
      area: 'Video decoding',
      choice: decode ? `GPU (${decode})` : 'CPU',
      why: decode
        ? 'the decode device opened at startup'
        : (hwDecodeDisabled() ?? d.tools.hwDecodeNote ?? 'no hardware decoder available'),
    },
  ]
}

const onnxChoices = (d: HostProfileDeps): HostChoice[] => {
  const win = (d.platform ?? process.platform) === 'win32'
  const shots = defaultShotProvider(d.env ?? process.env)
  return [
    {
      area: 'Matting & shot detection',
      choice: win
        ? `DirectML on the default GPU${shots === 'cpu' ? ' (shot detection: CPU)' : ''}`
        : 'CPU',
      why: win
        ? 'DirectX 12, works on AMD, Intel and NVIDIA GPUs; falls back to the CPU if it cannot load'
        : 'DirectML is Windows-only',
    },
    {
      area: 'Face & person tracking',
      choice: 'CPU',
      why: 'tiny models: per-frame upload/dispatch to the GPU costs more than it saves (measured on a Radeon 780M)',
    },
  ]
}

export const buildHostProfile = async (d: HostProfileDeps): Promise<HostProfile> => {
  const total = d.totalRam ?? os.totalmem()
  const ramGb = nominalRamGb(total)
  const setup = readSetupProfile(d.paths.root)
  const install = findLlmInstall(d.paths, d.env ?? process.env)
  const gpus = install ? await (d.listDevices ?? llamaDevices)(install.server) : undefined
  const known = gpus ?? (setup?.gpus ? setup.gpus : undefined)
  return {
    ram: { total, nominalGb: ramGb },
    gpus: known ?? null,
    choices: [
      ...(await llmChoices(d, setup, ramGb, known)),
      ...(await speechChoices(d, setup)),
      ...videoChoices(d),
      ...onnxChoices(d),
    ],
    setupAt: setup?.updatedAt ?? null,
  }
}
