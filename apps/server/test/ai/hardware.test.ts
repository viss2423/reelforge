/**
 * Hardware-dependent choices with simulated hosts: the GPU list llama.cpp reports, the LLM
 * the bootstrap installs (scripts/lib/hardware.ts, llm.ts), the whisper.cpp build
 * (whisper.ts), where llama-server offloads (ai/llm/devices.ts) and the Diagnostics host
 * profile (src/host.ts).
 *
 * The reference target is a ThinkPad T14 Gen 5 AMD: Ryzen 7 PRO 8840U, 16 GB DDR5 shared
 * with the Radeon 780M iGPU (~14.7 GB usable), no discrete GPU. Its device listing below is
 * SIMULATED in the format this llama.cpp build prints; the NVIDIA + Intel listing is the
 * real output of the dev host (RTX 4070 Laptop + Iris Xe, b12830).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  GiB,
  looksIntegrated,
  nominalRamGb,
  parseLlamaDevices,
  parseNvidiaLoad,
  pickLlmDevice,
  takenGpus,
  recommendLlmModel,
  activeModelWasAuto,
  vendorOf,
  type GpuDevice,
} from '../../../../scripts/lib/hardware.ts'
import { chooseLlmModel, LLM_MODELS } from '../../../../scripts/lib/llm.ts'
import {
  buildCandidates,
  resolveBinary,
  whisperBuildReason,
  type GhRelease,
  type HostInfo,
} from '../../../../scripts/lib/whisper.ts'
import { llmDeviceFor } from '../../src/ai/llm/devices.ts'
import { LLAMA_SERVER_EXE } from '../../src/ai/llm/runtime.ts'
import { buildHostProfile } from '../../src/host.ts'
import { makeTempDir } from './helpers.ts'

/** Real `llama-bench --list-devices` (stderr + stdout) on the dev host. */
const DEV_HOST = `load_backend: loaded RPC backend from C:\\x\\ggml-rpc.dll
ggml_vulkan: Found 2 Vulkan devices:
ggml_vulkan: 0 = NVIDIA GeForce RTX 4070 Laptop GPU (NVIDIA) | uma: 0 | rebar: 1 | fp16: 1 | bf16: 1 | fp4: 0 | warp size: 32 | shared memory: 49152 | int dot: 1 | matrix cores: NV_coopmat2v
ggml_vulkan: 1 = Intel(R) Iris(R) Xe Graphics (Intel Corporation) | uma: 1 | rebar: 1 | fp16: 1 | bf16: 0 | fp4: 0 | warp size: 32 | shared memory: 32768 | int dot: 1 | matrix cores: none
load_backend: loaded Vulkan backend from C:\\x\\ggml-vulkan.dll
load_backend: loaded CPU backend from C:\\x\\ggml-cpu-alderlake.dll
Available devices:
  Vulkan0: NVIDIA GeForce RTX 4070 Laptop GPU (7949 MiB, 7181 MiB free)
  Vulkan1: Intel(R) Iris(R) Xe Graphics (32603 MiB, 32603 MiB free)
`

/** SIMULATED: the T14 Gen 5 AMD (Radeon 780M only); memory per the BIOS UMA setting. */
const amd780m = (totalMiB: number): string => `ggml_vulkan: Found 1 Vulkan devices:
ggml_vulkan: 0 = AMD Radeon 780M Graphics (AMD proprietary driver) | uma: 1 | rebar: 1 | fp16: 1 | bf16: 1 | fp4: 0 | warp size: 64 | shared memory: 32768 | int dot: 1 | matrix cores: KHR_coopmat
Available devices:
  Vulkan0: AMD Radeon 780M Graphics (${totalMiB} MiB, ${totalMiB - 300} MiB free)
`

/** SIMULATED: a gaming laptop with a Radeon 780M listed before an RTX 4060 8 GB. */
const AMD_IGPU_PLUS_NVIDIA = `ggml_vulkan: 0 = AMD Radeon 780M Graphics (AMD proprietary driver) | uma: 1 | fp16: 1 | int dot: 1
ggml_vulkan: 1 = NVIDIA GeForce RTX 4060 Laptop GPU (NVIDIA) | uma: 0 | fp16: 1 | int dot: 1
Available devices:
  Vulkan0: AMD Radeon 780M Graphics (8192 MiB, 8000 MiB free)
  Vulkan1: NVIDIA GeForce RTX 4060 Laptop GPU (7957 MiB, 7700 MiB free)
`

const T14_RAM = 14.7e9 // what Windows reports as usable on the 16 GB T14
const DEV_RAM = 68_374_552_576 // the dev host's 64 GB
const Q4_4B_MTP = LLM_MODELS.find((m) => m.id === 'qwen3.5-4b-mtp')!.size
const Q4_9B = LLM_MODELS.find((m) => m.id === 'qwen3.5-9b')!.size

const gpu = (o: Partial<GpuDevice> & Pick<GpuDevice, 'id' | 'name'>): GpuDevice => ({
  vendor: vendorOf(o.name),
  integrated: false,
  totalMiB: 8192,
  freeMiB: 8000,
  ...o,
})

describe('GPU listing (llama-bench --list-devices)', () => {
  it('parses the dev host: a discrete NVIDIA card and an integrated Intel GPU', () => {
    expect(parseLlamaDevices(DEV_HOST)).toEqual([
      {
        id: 'Vulkan0',
        name: 'NVIDIA GeForce RTX 4070 Laptop GPU',
        vendor: 'nvidia',
        integrated: false,
        totalMiB: 7949,
        freeMiB: 7181,
        fp16: true,
      },
      {
        id: 'Vulkan1',
        name: 'Intel(R) Iris(R) Xe Graphics',
        vendor: 'intel',
        integrated: true,
        totalMiB: 32603,
        freeMiB: 32603,
        fp16: true,
      },
    ])
  })

  it('parses an AMD iGPU-only host, plain output and empty lists', () => {
    expect(parseLlamaDevices(amd780m(8192))).toMatchObject([
      { id: 'Vulkan0', vendor: 'amd', integrated: true, totalMiB: 8192, fp16: true },
    ])
    // llama-server's own listing has no uma flag (checked on b12830): Metal is integrated,
    // Vulkan devices are classified by name.
    expect(
      parseLlamaDevices(
        [
          'Available devices:',
          '  Vulkan0: NVIDIA GeForce RTX 4070 Laptop GPU (7949 MiB, 7181 MiB free)',
          '  Vulkan1: Intel(R) Iris(R) Xe Graphics (32603 MiB, 32603 MiB free)',
          '  Vulkan2: AMD Radeon 780M Graphics (8192 MiB, 8000 MiB free)',
          '  Vulkan3: AMD Radeon RX 7600 (8176 MiB, 8000 MiB free)',
          '',
        ].join('\n'),
      ).map((d) => d.integrated),
    ).toEqual([false, true, true, false])
    for (const n of [
      'AMD Radeon(TM) Graphics',
      'Intel(R) UHD Graphics 770',
      'Intel(R) Arc(TM) Graphics',
    ])
      expect([n, looksIntegrated(n)]).toEqual([n, true])
    for (const n of [
      'Intel(R) Arc(TM) A770 Graphics',
      'AMD Radeon RX 6600M',
      'AMD Radeon PRO W7600',
    ])
      expect([n, looksIntegrated(n)]).toEqual([n, false])
    expect(
      parseLlamaDevices('Available devices:\n  MTL0: Apple M3 (16384 MiB, 16000 MiB free)\n'),
    ).toMatchObject([{ id: 'MTL0', vendor: 'apple', integrated: true }])
    expect(parseLlamaDevices('Available devices:\n')).toEqual([])
    // Software rasterisers are never offload targets.
    expect(
      parseLlamaDevices(
        'Available devices:\n  Vulkan0: llvmpipe (LLVM 17.0.6) (32000 MiB, 32000 MiB free)\n',
      ),
    ).toEqual([])
  })

  it('names vendors', () => {
    expect(vendorOf('AMD Radeon RX 7600')).toBe('amd')
    expect(vendorOf('Intel(R) Arc(TM) A770 Graphics')).toBe('intel')
    expect(vendorOf('Intel(R) UHD Graphics 770')).toBe('intel')
    expect(vendorOf('NVIDIA GeForce GTX 1650')).toBe('nvidia')
    expect(vendorOf('Mali-G78')).toBe('other')
  })
})

describe('RAM classes', () => {
  it('rounds usable memory up to the marketed size', () => {
    expect(nominalRamGb(T14_RAM)).toBe(16)
    expect(nominalRamGb(DEV_RAM)).toBe(64)
    expect(nominalRamGb(7.6 * GiB)).toBe(8)
    expect(nominalRamGb(30 * GiB)).toBe(32) // 32 GB with a 2 GB iGPU reservation
    expect(nominalRamGb(11.5 * GiB)).toBe(12)
  })
})

/** A simulated host: usable RAM plus a device listing. */
const host = (ram: number, listing?: string) => ({
  totalRamBytes: ram,
  gpus: listing ? parseLlamaDevices(listing) : [],
})
const devHostDevices = async () => parseLlamaDevices(DEV_HOST)

describe('LLM model recommendation', () => {
  it('T14 Gen 5 AMD (16 GB shared with the 780M): the 4B with MTP', () => {
    const r = recommendLlmModel(host(T14_RAM, amd780m(8192)))
    expect(r.id).toBe('qwen3.5-4b-mtp')
    expect(r.reason).toMatch(/16 GB RAM shared with the integrated GPU \(AMD Radeon 780M/)
  })

  it('9B only with a >= 8 GB discrete GPU or >= 32 GB RAM', () => {
    expect(recommendLlmModel(host(DEV_RAM, DEV_HOST)).id).toBe('qwen3.5-9b')
    // 16 GB laptop with an 8 GB card (reported 7957 MiB).
    expect(recommendLlmModel(host(15.3 * GiB, AMD_IGPU_PLUS_NVIDIA))).toMatchObject({
      id: 'qwen3.5-9b',
      reason: expect.stringMatching(/discrete GPU with 7\.8 GB \(NVIDIA GeForce RTX 4060/),
    })
    // 16 GB with a 4 GB card: the 4B.
    const small = [
      gpu({ id: 'Vulkan0', name: 'NVIDIA GeForce RTX 3050 Laptop GPU', totalMiB: 3964 }),
    ]
    expect(recommendLlmModel({ totalRamBytes: 15.3 * GiB, gpus: small }).id).toBe('qwen3.5-4b-mtp')
    // 32 GB of RAM (2 GB reserved by the iGPU) without a dGPU.
    expect(recommendLlmModel(host(30 * GiB, amd780m(2048))).id).toBe('qwen3.5-9b')
    // 24 GB: not enough for the 9B.
    expect(recommendLlmModel(host(23.4 * GiB, amd780m(2048))).id).toBe('qwen3.5-4b-mtp')
  })

  it('the 2B on 8 GB hosts', () => {
    expect(recommendLlmModel(host(7.4 * GiB)).id).toBe('qwen3.5-2b')
  })

  it('bootstrap keeps an installed model and only reports the recommendation', () => {
    const t14 = host(T14_RAM, amd780m(8192))
    expect(chooseLlmModel({ host: t14 })).toMatchObject({
      model: { id: 'qwen3.5-4b-mtp' },
      recommended: { id: 'qwen3.5-4b-mtp' },
    })
    // The dev host already has the 9B: a re-run keeps it (also its recommendation).
    const dev = chooseLlmModel({ host: host(DEV_RAM, DEV_HOST), active: 'Qwen3.5-9B-Q4_K_M.gguf' })
    expect(dev.model.id).toBe('qwen3.5-9b')
    expect(dev.reason).toMatch(/discrete GPU/)
    // A data dir copied onto the T14 with the 9B active: kept, with a pointer to the 4B.
    const kept = chooseLlmModel({ host: t14, active: 'Qwen3.5-9B-Q4_K_M.gguf' })
    expect(kept.model.id).toBe('qwen3.5-9b')
    expect(kept.reason).toMatch(/--llm-model qwen3\.5-4b-mtp to switch/)
    // --llm-model wins and says what would have been recommended.
    const forced = chooseLlmModel({ host: t14, requested: 'qwen3.5-9b' })
    expect(forced.model.id).toBe('qwen3.5-9b')
    expect(forced.reason).toMatch(/recommended for this host: qwen3\.5-4b-mtp/)
    // An unknown active file (a hand-dropped GGUF) falls back to the recommendation.
    expect(chooseLlmModel({ host: t14, active: 'mine.gguf' }).model.id).toBe('qwen3.5-4b-mtp')
  })

  it('an earlier automatic pick follows a changed recommendation; an owner pick stays', () => {
    const t14 = host(T14_RAM, amd780m(8192))
    const rec = chooseLlmModel({ host: t14 }).recommended
    const old = 'Qwen3.5-2B-Q4_K_M.gguf'
    const auto = (reason: string, extra: { auto?: boolean } = {}) => ({
      model: 'qwen3.5-2b',
      file: old,
      recommended: 'qwen3.5-2b',
      reason,
      ...extra,
    })
    // Older profiles: the recommendation as the reason means bootstrap picked it.
    expect(activeModelWasAuto(auto('16 GB RAM: the 2B model…'), old)).toBe(true)
    expect(activeModelWasAuto(auto('--llm-model (also the recommendation: …)'), old)).toBe(false)
    expect(activeModelWasAuto(auto('already installed and active; …'), old)).toBe(false)
    // Newer profiles say so; a different active file than the recorded one is the owner's.
    expect(activeModelWasAuto(auto('…', { auto: false }), old)).toBe(false)
    expect(activeModelWasAuto(auto('…', { auto: true }), old)).toBe(true)
    expect(activeModelWasAuto(auto('…', { auto: true }), 'mine.gguf')).toBe(false)
    expect(activeModelWasAuto(undefined, old)).toBe(false)

    const upgraded = chooseLlmModel({ host: t14, active: old, activeAuto: true })
    expect(upgraded.model.id).toBe(rec.id)
    expect(upgraded.reason).toMatch(/replaces qwen3\.5-2b, the earlier automatic choice/)
    expect(chooseLlmModel({ host: t14, active: old, activeAuto: false }).model.id).toBe(
      'qwen3.5-2b',
    )
    // --llm-model still wins over everything.
    expect(
      chooseLlmModel({ host: t14, active: old, activeAuto: true, requested: 'qwen3.5-2b' }).model
        .id,
    ).toBe('qwen3.5-2b')
  })
})

describe('LLM offload device', () => {
  it('T14: the 780M gets every layer of the 4B, also when it reports only a 512 MB carve-out', () => {
    for (const mib of [8192, 512]) {
      const p = pickLlmDevice(parseLlamaDevices(amd780m(mib)), Q4_4B_MTP, T14_RAM)
      expect(p).toMatchObject({ device: 'Vulkan0', backend: 'gpu' })
      expect(p.reason).toMatch(/integrated GPU \(shared memory/)
    }
  })

  it('mixed hosts pick the discrete card wherever it is listed', () => {
    expect(pickLlmDevice(parseLlamaDevices(DEV_HOST), Q4_9B, DEV_RAM)).toMatchObject({
      device: 'Vulkan0',
      backend: 'gpu',
      gpu: { vendor: 'nvidia' },
    })
    expect(
      pickLlmDevice(parseLlamaDevices(AMD_IGPU_PLUS_NVIDIA), Q4_4B_MTP, 16 * GiB),
    ).toMatchObject({
      device: 'Vulkan1',
      gpu: { vendor: 'nvidia' },
    })
    // Two discrete cards (AMD + Intel Arc): the one with more memory.
    const two = [
      gpu({ id: 'Vulkan0', name: 'Intel(R) Arc(TM) A380 Graphics', totalMiB: 6000 }),
      gpu({ id: 'Vulkan1', name: 'AMD Radeon RX 7600', totalMiB: 8176 }),
      gpu({ id: 'Vulkan2', name: 'AMD Radeon(TM) Graphics', integrated: true, totalMiB: 2048 }),
    ]
    expect(pickLlmDevice(two, Q4_4B_MTP, 32 * GiB).device).toBe('Vulkan1')
  })

  it('a card another program has filled is passed over, and used again when it is free', () => {
    const gpus = parseLlamaDevices(DEV_HOST)
    const nvidia = gpus.find((g) => g.vendor === 'nvidia')!
    const load = (free: number) => parseNvidiaLoad(`${nvidia.name}, ${free}, 100\r\nnonsense\r\n`)
    const pick = (free: number) =>
      pickLlmDevice(gpus, Q4_4B_MTP, DEV_RAM, takenGpus(gpus, load(free), Q4_4B_MTP))
    expect(pick(2697).device).not.toBe(nvidia.id)
    expect(pick(2697).gpu?.integrated).toBe(true)
    expect(pick(2697).reason).toMatch(/in use by another program/)
    expect(pick(7181).device).toBe(nvidia.id)
    // No driver tool (AMD, Intel): nothing is known to be taken.
    expect(takenGpus(gpus, [], Q4_4B_MTP).size).toBe(0)
    const all = new Set(gpus.map((g) => g.id))
    expect(pickLlmDevice(gpus, Q4_4B_MTP, DEV_RAM, all)).toMatchObject({ backend: 'cpu' })
  })

  it('a discrete card too small for the model leaves it to the iGPU', () => {
    const gpus = [
      gpu({ id: 'Vulkan0', name: 'NVIDIA GeForce MX450', totalMiB: 1994 }),
      gpu({
        id: 'Vulkan1',
        name: 'AMD Radeon 780M Graphics',
        integrated: true,
        totalMiB: 512,
        fp16: true,
      }),
    ]
    const p = pickLlmDevice(gpus, Q4_4B_MTP, T14_RAM)
    expect(p.device).toBe('Vulkan1')
    expect(p.reason).toMatch(/discrete GPU has too little memory/)
  })

  it('falls back to the CPU without a usable GPU, and leaves it to llama.cpp when unknown', () => {
    expect(pickLlmDevice([], Q4_4B_MTP, T14_RAM)).toMatchObject({ device: 'none', backend: 'cpu' })
    const noFp16 = [gpu({ id: 'Vulkan0', name: 'Old iGPU', integrated: true, fp16: false })]
    expect(pickLlmDevice(noFp16, Q4_4B_MTP, T14_RAM)).toMatchObject({
      backend: 'cpu',
      reason: expect.stringMatching(/no fp16/),
    })
    // 8 GB host: half the RAM is not enough for the 9B on its iGPU.
    expect(pickLlmDevice(parseLlamaDevices(amd780m(512)), Q4_9B, 7.4 * GiB).backend).toBe('cpu')
    expect(pickLlmDevice(undefined, Q4_4B_MTP)).toMatchObject({
      device: undefined,
      backend: 'default',
    })
  })

  it('honours REELFORGE_LLM_DEVICE overrides', async () => {
    const list = devHostDevices
    const base = { server: 'x', model: 'missing.gguf', device: 'auto' as const }
    expect(await llmDeviceFor({ ...base, device: 'cpu' }, list)).toMatchObject({ device: 'none' })
    expect(
      await llmDeviceFor({ ...base, device: 'gpu', gpuDevice: 'vulkan1' }, list),
    ).toMatchObject({ device: 'Vulkan1', backend: 'gpu', gpu: { vendor: 'intel' } })
    expect(await llmDeviceFor({ ...base, device: 'gpu' }, async () => [], T14_RAM)).toMatchObject({
      device: undefined,
      backend: 'default',
    })
    expect(await llmDeviceFor(base, list, DEV_RAM, undefined, async () => [])).toMatchObject({
      device: 'Vulkan0',
    })
  })
})

describe('whisper.cpp build on AMD/Intel hosts', () => {
  /** Asset names of the v1.9.6 release (nightly b5907), as published. */
  const releases: GhRelease[] = [
    {
      tag_name: 'v1.9.6',
      draft: false,
      prerelease: false,
      published_at: '2026-11-23T17:51:11Z',
      body: '**Nightly build:** [b5907](https://github.com/ggml-org/whisper.cpp/releases/tag/b5907)',
      assets: [],
    },
    {
      tag_name: 'b5907',
      draft: false,
      prerelease: true,
      published_at: '2026-11-20T15:48:53Z',
      assets: [
        'whisper-bin-win-cpu-arm64.zip',
        'whisper-bin-win-cuda-11.8.0-x64.zip',
        'whisper-bin-win-cuda-12.4.0-x64.zip',
        'whisper-bin-Win32.zip',
        'whisper-bin-x64.zip',
        'whisper-blas-bin-x64.zip',
      ].map((name) => ({
        name,
        size: 1,
        digest: `sha256:${'a'.repeat(64)}`,
        browser_download_url: `https://example.invalid/${name}`,
      })),
    },
  ]
  const amd: HostInfo = {
    platform: 'win32',
    arch: 'x64',
    cpuOnly: false,
    hasNvidia: false,
    hasVulkan: true,
  }

  it('takes the CPU build on the T14 (no CUDA, no Windows Vulkan asset) and says why', () => {
    const r = resolveBinary(releases, buildCandidates(amd))!
    expect(r.build).toBe('cpu')
    expect(r.asset.name).toBe('whisper-bin-x64.zip')
    expect(whisperBuildReason(amd, r.build)).toMatch(
      /no NVIDIA GPU \(no CUDA\) and upstream publishes no Windows Vulkan build: CPU/,
    )
  })

  it('takes CUDA on an NVIDIA host and honours --cpu-only', () => {
    const nv = { ...amd, hasNvidia: true }
    expect(resolveBinary(releases, buildCandidates(nv))?.build).toBe('cuda')
    expect(whisperBuildReason(nv, 'cuda')).toMatch(/NVIDIA GPU found/)
    const cpuOnly = { ...nv, cpuOnly: true, hasNvidia: false, hasVulkan: false }
    expect(resolveBinary(releases, buildCandidates(cpuOnly))?.build).toBe('cpu')
    expect(whisperBuildReason(cpuOnly, 'cpu')).toMatch(/--cpu-only/)
    expect(whisperBuildReason(amd, 'blas', 'blas')).toBe('--whisper-build blas')
  })
})

describe('host profile (Diagnostics)', () => {
  const tmp = makeTempDir('host-profile')
  afterAll(() => tmp.cleanup())

  /** A data dir as `pnpm bootstrap` leaves it on the T14 (files are empty stand-ins). */
  const t14DataDir = () => {
    const root = path.join(tmp.dir, 'data')
    const paths = { root, bin: path.join(root, 'bin'), models: path.join(root, 'models') }
    const llmBin = path.join(paths.bin, 'llm-b12830')
    mkdirSync(llmBin, { recursive: true })
    writeFileSync(path.join(llmBin, LLAMA_SERVER_EXE), '')
    mkdirSync(path.join(paths.models, 'llm'), { recursive: true })
    writeFileSync(path.join(paths.models, 'llm', 'Qwen3.5-4B-MTP-Q4_K_M.gguf'), '')
    writeFileSync(
      path.join(paths.models, 'llm', 'default.json'),
      JSON.stringify({ model: 'Qwen3.5-4B-MTP-Q4_K_M.gguf' }),
    )
    const asr = path.join(paths.models, 'asr', 'parakeet-tdt-0.6b-v3-int8')
    mkdirSync(asr, { recursive: true })
    for (const f of [
      'nemo128.onnx',
      'encoder-model.int8.onnx',
      'decoder_joint-model.int8.onnx',
      'vocab.txt',
    ])
      writeFileSync(path.join(asr, f), '')
    const whisperDir = path.join(paths.bin, 'whisper')
    mkdirSync(whisperDir, { recursive: true })
    writeFileSync(path.join(whisperDir, 'whisper-cli.exe'), '')
    writeFileSync(path.join(whisperDir, 'VERSION.json'), JSON.stringify({ build: 'cpu' }))
    writeFileSync(
      path.join(root, 'host-profile.json'),
      JSON.stringify({
        updatedAt: '2026-12-07T10:00:00.000Z',
        whisper: { build: 'cpu', reason: 'no NVIDIA GPU (no CUDA): CPU build' },
        llm: {
          model: 'qwen3.5-4b-mtp',
          file: 'Qwen3.5-4B-MTP-Q4_K_M.gguf',
          recommended: 'qwen3.5-4b-mtp',
          reason: '16 GB RAM shared with the integrated GPU',
        },
      }),
    )
    return { paths, whisper: path.join(whisperDir, 'whisper-cli.exe') }
  }

  it('explains the T14 Gen 5 AMD choices', async () => {
    const { paths, whisper } = t14DataDir()
    const p = await buildHostProfile({
      paths,
      tools: {
        ffmpeg: 'ffmpeg',
        hwEncoders: { h264: 'h264_amf', hevc: 'hevc_amf', av1: 'av1_amf' },
        swEncoders: { h264: 'libx264', hevc: 'libx265', av1: 'libsvtav1' },
        whisper,
        hwDecode: 'd3d11va',
      },
      gpuEncodeConcurrency: 1,
      env: {},
      platform: 'win32',
      totalRam: T14_RAM,
      listDevices: async () => parseLlamaDevices(amd780m(8192)),
      hybridBlocker: async () => undefined,
    })
    expect(p.ram.nominalGb).toBe(16)
    expect(p.gpus).toMatchObject([{ name: 'AMD Radeon 780M Graphics', integrated: true }])
    expect(p.setupAt).toBe('2026-12-07T10:00:00.000Z')
    const by = Object.fromEntries(p.choices.map((c) => [c.area, c]))
    expect(by['AI model']).toMatchObject({
      choice: 'Qwen3.5-4B-MTP-Q4_K_M · fast decoding (MTP)',
      why: '16 GB RAM shared with the integrated GPU',
    })
    expect(by['AI model runs on']?.choice).toBe('AMD Radeon 780M Graphics (Vulkan0)')
    expect(by['AI model runs on']?.why).toMatch(/integrated GPU .*unloaded after 5 min idle/)
    expect(by['Speech recognition']?.choice).toBe('Parakeet v3 on the CPU')
    expect(by['Other languages']?.choice).toMatch(/whisper on the GPU \(FFmpeg filter\)/)
    expect(by['Other languages']?.why).toMatch(/whisper\.cpp build: no NVIDIA GPU/)
    expect(by['Video encoding']).toMatchObject({
      choice: 'AMD AMF (h264_amf, hevc_amf, av1_amf)',
      why: expect.stringMatching(/1 GPU export at a time/),
    })
    expect(by['Video decoding']?.choice).toBe('GPU (d3d11va)')
    expect(by['Matting & shot detection']?.choice).toMatch(/^DirectML/)
    expect(p.choices.some((c) => c.warn)).toBe(false)
  })

  it('warns when the 9B is forced onto the 16 GB iGPU host, and without encoders', async () => {
    const { paths, whisper } = t14DataDir()
    writeFileSync(path.join(paths.models, 'llm', 'Qwen3.5-9B-Q4_K_M.gguf'), '')
    const p = await buildHostProfile({
      paths,
      tools: { ffmpeg: 'ffmpeg', hwEncoders: {}, whisper },
      gpuEncodeConcurrency: 1,
      env: { REELFORGE_LLM_MODEL: 'Qwen3.5-9B-Q4_K_M.gguf' },
      platform: 'win32',
      totalRam: T14_RAM,
      listDevices: async () => parseLlamaDevices(amd780m(8192)),
      hybridBlocker: async () => 'this FFmpeg has no whisper filter',
    })
    const by = Object.fromEntries(p.choices.map((c) => [c.area, c]))
    expect(by['AI model']).toMatchObject({
      warn: true,
      why: expect.stringMatching(/recommended: qwen3\.5-4b-mtp/),
    })
    expect(by['Video encoding']).toMatchObject({ warn: true, choice: 'CPU (libx264)' })
    expect(by['Other languages']?.choice).toBe('whisper-cli on the CPU')
  })
})
