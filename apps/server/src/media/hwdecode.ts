/**
 * Hardware video DECODE: whether it works on this host right now, and the software fallback.
 *
 * `ffmpeg -hwaccels` only says what was compiled in. A host without a usable GPU (CI runners,
 * VMs, an RDP session, a service started at boot in session 0) still lists d3d11va, and an
 * explicit `-hwaccel d3d11va` then fails the whole run: "Device creation failed … No device
 * available for decoder". So:
 *
 * 1. The toolchain probe creates the device once (`-init_hw_device`, ~0.2 s, in parallel with
 *    the other probes) and the result is kept for the life of the process. It is not stored
 *    across boots: the same machine can boot into a session with or without a GPU.
 * 2. Every hardware-decode run goes through {@link withHwDecodeFallback} (or checks
 *    {@link isHwDecodeFailure} itself): a device error retries once in software, logs it and
 *    turns hardware decode off for the rest of the session.
 *
 * `REELFORGE_HWACCEL=off` turns hardware decode off (no probe). `REELFORGE_HWACCEL=broken` is
 * for tests: the probe "passes" but every hardware decode asks for a device that cannot be
 * created, so the real suites exercise the software retry end to end.
 */
import type { Logger } from '../contracts.ts'
import { run } from './ffmpeg.ts'

export type HwDecodeApi = 'd3d11va' | 'videotoolbox'

/** What the probe found (cached per FFmpeg binary for the process). */
export interface HwDecodeProbe {
  api?: HwDecodeApi
  /** Why there is no hardware decode (env override, probe failure, nothing compiled in). */
  reason?: string
}

export type HwaccelMode = 'auto' | 'off' | 'broken'

export const hwaccelMode = (env: NodeJS.ProcessEnv = process.env): HwaccelMode => {
  const v = (env.REELFORGE_HWACCEL ?? '').trim().toLowerCase()
  if (['off', '0', 'false', 'no', 'none', 'software', 'cpu'].includes(v)) return 'off'
  if (v === 'broken') return 'broken'
  return 'auto'
}

/** The explicit decode API worth probing on a platform (others use `-hwaccel auto`). */
export const preferredHwDecode = (platform: NodeJS.Platform): HwDecodeApi | undefined =>
  platform === 'win32' ? 'd3d11va' : platform === 'darwin' ? 'videotoolbox' : undefined

/** argv that creates the decode device and pushes one tiny frame through FFmpeg. */
export const hwDecodeProbeArgs = (api: HwDecodeApi): string[] => [
  '-hide_banner',
  '-nostdin',
  '-loglevel',
  'error',
  '-init_hw_device',
  `${api}=rfprobe`,
  '-f',
  'lavfi',
  '-i',
  'nullsrc=s=64x64:r=1',
  '-frames:v',
  '1',
  '-f',
  'null',
  '-',
]

/** FFmpeg's wording when a hardware device/decoder cannot be set up. */
const HW_FAILURE =
  /Device creation failed|No device available for decoder|Hardware device setup failed|Failed to create Direct3D device|hwaccel initiali[sz]ation returned error|Failed setup for format (d3d11|dxva2|videotoolbox|vaapi|cuda|qsv)|Cannot load nvcuda|Failed to initialise VAAPI|No VA display found/i

/** True when FFmpeg output (a string, stderr lines or an error carrying them) is a HW decode failure. */
export const isHwDecodeFailure = (out: unknown): boolean => {
  if (typeof out === 'string') return HW_FAILURE.test(out)
  if (Array.isArray(out)) return out.some((l) => typeof l === 'string' && HW_FAILURE.test(l))
  if (out instanceof Error) {
    const e = out as Error & { stderr?: unknown; stderrTail?: unknown }
    return (
      isHwDecodeFailure(e.stderr) || isHwDecodeFailure(e.stderrTail) || HW_FAILURE.test(e.message)
    )
  }
  return false
}

/** Device args that always fail to open (REELFORGE_HWACCEL=broken). */
const brokenArgs = (platform: NodeJS.Platform): string[] =>
  platform === 'win32'
    ? ['-hwaccel', 'dxva2', '-hwaccel_device', '99']
    : ['-hwaccel', 'vaapi', '-hwaccel_device', '/dev/dri/reelforge-missing']

interface State {
  probes: Map<string, Promise<HwDecodeProbe>>
  disabled?: string
  /** Why the Vulkan decode-and-shrink path is off for this session. */
  gpuScaleOff?: string
  log?: Logger
}
const state: State = { probes: new Map() }

/** Session logger for fallback warnings (the toolchain registers the app logger). */
export const setHwDecodeLogger = (log: Logger | undefined): void => {
  state.log = log
}

export interface ProbeOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** `ffmpeg -hwaccels` output, when already known (skips the probe if the API is absent). */
  hwaccels?: readonly string[]
  timeoutMs?: number
  /** Test seam: the probe run (rejects when the device cannot be created). */
  runProbe?: (ffmpeg: string, args: string[]) => Promise<unknown>
}

/** Probes hardware decode for `ffmpeg` once per process (concurrent callers share the run). */
export const probeHwDecode = (ffmpeg: string, o: ProbeOptions = {}): Promise<HwDecodeProbe> => {
  const platform = o.platform ?? process.platform
  const mode = hwaccelMode(o.env)
  const key = `${ffmpeg}|${platform}|${mode}`
  let p = state.probes.get(key)
  if (!p) {
    p = (async (): Promise<HwDecodeProbe> => {
      const api = preferredHwDecode(platform)
      if (mode === 'off') return { reason: 'turned off (REELFORGE_HWACCEL=off)' }
      if (!api) return { reason: `no explicit hardware decoder on ${platform}` }
      if (mode === 'broken') return { api }
      if (o.hwaccels && !o.hwaccels.includes(api)) return { reason: `FFmpeg has no ${api}` }
      const probe =
        o.runProbe ??
        ((bin: string, args: string[]) => run(bin, args, { timeoutMs: o.timeoutMs ?? 10_000 }))
      try {
        await probe(ffmpeg, hwDecodeProbeArgs(api))
        return { api }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const tail = (err as { stderr?: unknown }).stderr
        const detail = typeof tail === 'string' && tail.trim() ? tail.trim() : msg
        return { reason: `${api} device unavailable: ${detail.split(/\r?\n/).slice(-2).join(' ')}` }
      }
    })()
    state.probes.set(key, p)
  }
  return p
}

/** Turns hardware decode off for the rest of the session (logged once). */
export const disableHwDecode = (reason: string, log: Logger | undefined = state.log): void => {
  if (state.disabled !== undefined) return
  state.disabled = reason
  log?.warn(
    { reason },
    'hardware decode failed; using software decode for the rest of this session',
  )
}

/** Why hardware decode was turned off at runtime, if it was. */
export const hwDecodeDisabled = (): string | undefined => state.disabled

/** The toolchain's verified decode API unless it has failed since (or is turned off). */
export const activeHwDecode = <T extends string>(api: T | undefined): T | undefined =>
  api !== undefined && state.disabled === undefined && hwaccelMode() !== 'off' ? api : undefined

/**
 * Input args that turn on hardware decode for `api` (`-hwaccel d3d11va`), honouring the
 * runtime switch-off and the test override.
 */
export const hwaccelInputArgs = (
  api: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string[] => {
  if (api === undefined || state.disabled !== undefined) return []
  const mode = hwaccelMode()
  if (mode === 'off') return []
  return mode === 'broken' ? brokenArgs(platform) : ['-hwaccel', api]
}

/**
 * Applies the test override to a compiled argv (the export compiler emits plain
 * `-hwaccel <api>` pairs): with REELFORGE_HWACCEL=broken each pair becomes a device that
 * cannot be created. Other modes leave `args` as they are.
 */
export const applyHwaccelOverride = (
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string[] => {
  if (hwaccelMode() !== 'broken') return [...args]
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-hwaccel' && i + 1 < args.length) {
      out.push(...brokenArgs(platform))
      i++
    } else out.push(args[i]!)
  }
  return out
}

/**
 * Hardware-decode args for AI analysis passes (scene cuts, frame sampling): the explicit
 * probed API on Windows/macOS (d3d11va measured fastest on the 780M: a 30 s 4K HEVC clip
 * decodes+samples in 6.4 s vs 8.1 s with `auto` and 17.9 s in software), `auto` elsewhere
 * (which falls back to software by itself), nothing when unavailable.
 */
export const analysisHwaccelArgs = async (
  ffmpeg: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> => {
  if (state.disabled !== undefined || hwaccelMode() === 'off') return []
  if (!preferredHwDecode(platform)) {
    return hwaccelMode() === 'broken' ? brokenArgs(platform) : ['-hwaccel', 'auto']
  }
  const { api } = await probeHwDecode(ffmpeg, { platform })
  return hwaccelInputArgs(api, platform)
}

/**
 * Runs `attempt` with hardware-decode args; if FFmpeg fails because the device cannot be set
 * up, turns hardware decode off for the session and runs it once more in software.
 */
export const withHwDecodeFallback = async <T>(
  hwArgs: readonly string[],
  attempt: (hwArgs: readonly string[]) => Promise<T>,
  log?: Logger,
): Promise<T> => {
  try {
    return await attempt(hwArgs)
  } catch (err) {
    if (hwArgs.length === 0 || !isHwDecodeFailure(err)) throw err
    disableHwDecode(err instanceof Error ? err.message : String(err), log)
    return attempt([])
  }
}

/**
 * Vulkan decode + scale, used for proxies of large sources (media/proxy.ts). There is no startup
 * probe: the first proxy tries it, and a host where it cannot start uses the other decode paths
 * for the rest of the session.
 */
export const gpuScale = {
  /** Only next to a verified D3D11 device: that is a real GPU with a driver, not a CI runner. */
  available: (api: string | undefined): boolean =>
    api === 'd3d11va' &&
    state.gpuScaleOff === undefined &&
    state.disabled === undefined &&
    hwaccelMode() === 'auto',
  failed: (err: unknown, unusable: boolean): void => {
    const reason = err instanceof Error ? err.message : String(err)
    if (unusable) state.gpuScaleOff = reason
    state.log?.warn({ reason, unusable }, 'GPU proxy scaling failed; using the standard path')
  },
}

/** Test seam: forget probes and the runtime switch-off. */
export const resetHwDecodeForTests = (): void => {
  state.probes.clear()
  state.disabled = undefined
  state.gpuScaleOff = undefined
}
