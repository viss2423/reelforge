/**
 * Hardware-decode availability and the software fallback (src/media/hwdecode.ts), with the
 * device probe mocked: a GPU-less host (the Windows CI runner, a VM, session 0) must decode in
 * software, and a device failure at run time must retry once in software and stay there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  analysisHwaccelArgs,
  applyHwaccelOverride,
  activeHwDecode,
  hwaccelInputArgs,
  hwaccelMode,
  hwDecodeDisabled,
  hwDecodeProbeArgs,
  isHwDecodeFailure,
  probeHwDecode,
  resetHwDecodeForTests,
  withHwDecodeFallback,
} from '../../src/media/hwdecode.ts'
import { ToolError } from '../../src/ai/proc.ts'
import { FfmpegError } from '../../src/render/ffmpeg.ts'

/** stderr of `-hwaccel d3d11va` on the GPU-less windows-latest runner (FFmpeg 9.1). */
const CI_STDERR = `Device creation failed: -1313558101.
[vist#0:0/h264 @ 000001bba8f93d00] [dec:h264 @ 000001bba8f95300] No device available for decoder: device type d3d11va needed for codec h264.
[vist#0:0/h264 @ 000001bba8f93d00] [dec:h264 @ 000001bba8f95300] Hardware device setup failed for decoder: Unknown error occurred
Error opening output file pipe:1.
Error opening output files: Unknown error occurred`

type LogFn = (obj: unknown, msg?: string) => void
type Probe = (ffmpeg: string, args: string[]) => Promise<unknown>
const log = {
  info: vi.fn<LogFn>(),
  warn: vi.fn<LogFn>(),
  error: vi.fn<LogFn>(),
  debug: vi.fn<LogFn>(),
}

// Independent of how the suite itself was started (e.g. REELFORGE_HWACCEL=off).
beforeEach(() => {
  vi.stubEnv('REELFORGE_HWACCEL', '')
})

afterEach(() => {
  resetHwDecodeForTests()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('hwaccel mode (REELFORGE_HWACCEL)', () => {
  it('is auto by default, off for off/0/false/none/software, broken for the test override', () => {
    expect(hwaccelMode({})).toBe('auto')
    for (const v of ['off', 'OFF', '0', 'false', 'none', 'software', ' cpu '])
      expect(hwaccelMode({ REELFORGE_HWACCEL: v })).toBe('off')
    expect(hwaccelMode({ REELFORGE_HWACCEL: 'broken' })).toBe('broken')
    expect(hwaccelMode({ REELFORGE_HWACCEL: 'on' })).toBe('auto')
  })
})

describe('probe', () => {
  it('creates the device with a one-frame run', () => {
    const args = hwDecodeProbeArgs('d3d11va')
    expect(args).toContain('-init_hw_device')
    expect(args[args.indexOf('-init_hw_device') + 1]).toMatch(/^d3d11va=/)
    expect(args.slice(-5)).toEqual(['-frames:v', '1', '-f', 'null', '-'])
  })

  it('a working device (the owner’s 780M) keeps hardware decode on', async () => {
    const runProbe = vi.fn<Probe>(async () => undefined)
    const p = await probeHwDecode('ffmpeg-ok', { platform: 'win32', env: {}, runProbe })
    expect(p).toEqual({ api: 'd3d11va' })
    expect(runProbe).toHaveBeenCalledWith('ffmpeg-ok', hwDecodeProbeArgs('d3d11va'))
    expect(await analysisHwaccelArgs('ffmpeg-ok', 'win32')).toEqual(['-hwaccel', 'd3d11va'])
    expect(hwaccelInputArgs('d3d11va', 'win32')).toEqual(['-hwaccel', 'd3d11va'])
    expect(activeHwDecode('d3d11va')).toBe('d3d11va')
  })

  it('no device (CI runner, VM, session 0) → software, with the reason', async () => {
    const runProbe = vi.fn<Probe>(async () => {
      throw Object.assign(new Error('ffmpeg failed'), {
        stderr: 'Device creation failed: -1313558101.',
      })
    })
    const p = await probeHwDecode('ffmpeg-none', { platform: 'win32', env: {}, runProbe })
    expect(p.api).toBeUndefined()
    expect(p.reason).toMatch(/d3d11va device unavailable: Device creation failed/)
    expect(await analysisHwaccelArgs('ffmpeg-none', 'win32')).toEqual([])
  })

  it('runs once per FFmpeg binary, shared by concurrent callers', async () => {
    let calls = 0
    const runProbe = async (): Promise<void> => {
      calls++
      await new Promise((r) => setTimeout(r, 20))
    }
    const all = await Promise.all(
      [1, 2, 3].map(() => probeHwDecode('ffmpeg-shared', { platform: 'win32', env: {}, runProbe })),
    )
    expect(all.every((p) => p.api === 'd3d11va')).toBe(true)
    expect(calls).toBe(1)
  })

  it('skips the probe when FFmpeg lacks the API or it is turned off', async () => {
    const runProbe = vi.fn<Probe>(async () => undefined)
    expect(
      await probeHwDecode('ffmpeg-noapi', {
        platform: 'win32',
        env: {},
        hwaccels: ['cuda'],
        runProbe,
      }),
    ).toEqual({ reason: 'FFmpeg has no d3d11va' })
    expect(
      (
        await probeHwDecode('ffmpeg-off', {
          platform: 'win32',
          env: { REELFORGE_HWACCEL: 'off' },
          runProbe,
        })
      ).reason,
    ).toMatch(/REELFORGE_HWACCEL=off/)
    expect(runProbe).not.toHaveBeenCalled()
  })

  it('Linux keeps `-hwaccel auto` (FFmpeg falls back by itself); off turns it off', async () => {
    expect(await analysisHwaccelArgs('ffmpeg-linux', 'linux')).toEqual(['-hwaccel', 'auto'])
    vi.stubEnv('REELFORGE_HWACCEL', 'off')
    expect(await analysisHwaccelArgs('ffmpeg-linux', 'linux')).toEqual([])
    expect(hwaccelInputArgs('d3d11va', 'win32')).toEqual([])
    expect(activeHwDecode('d3d11va')).toBeUndefined()
  })
})

describe('runtime fallback', () => {
  it('recognises FFmpeg device failures in strings, stderr lines and errors', () => {
    expect(isHwDecodeFailure(CI_STDERR)).toBe(true)
    expect(isHwDecodeFailure(CI_STDERR.split('\n'))).toBe(true)
    expect(isHwDecodeFailure(new ToolError('ffmpeg', 1, CI_STDERR.split('\n')))).toBe(true)
    expect(isHwDecodeFailure(new FfmpegError(1, CI_STDERR))).toBe(true)
    expect(isHwDecodeFailure('Failed to create Direct3D device')).toBe(true)
    // Ordinary failures are not retried.
    expect(isHwDecodeFailure('does-not-exist.mp4: No such file or directory')).toBe(false)
    expect(isHwDecodeFailure(new ToolError('ffmpeg', 1, ['Invalid data found']))).toBe(false)
    expect(isHwDecodeFailure(undefined)).toBe(false)
  })

  it('retries once in software, logs, and stays in software for the session', async () => {
    const tried: (readonly string[])[] = []
    const result = await withHwDecodeFallback(
      ['-hwaccel', 'd3d11va'],
      async (hw) => {
        tried.push(hw)
        if (hw.length) throw new ToolError('ffmpeg', 1, CI_STDERR.split('\n'))
        return 'decoded'
      },
      log,
    )
    expect(result).toBe('decoded')
    expect(tried).toEqual([['-hwaccel', 'd3d11va'], []])
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(hwDecodeDisabled()).toMatch(/No device available/)
    // Later runs don't even try.
    expect(hwaccelInputArgs('d3d11va', 'win32')).toEqual([])
    expect(activeHwDecode('d3d11va')).toBeUndefined()
    const runProbe = vi.fn<Probe>(async () => undefined)
    await probeHwDecode('ffmpeg-later', { platform: 'win32', env: {}, runProbe })
    expect(await analysisHwaccelArgs('ffmpeg-later', 'win32')).toEqual([])
  })

  it('does not retry other failures, or runs that were already in software', async () => {
    const other = vi.fn<() => Promise<never>>(async () => {
      throw new ToolError('ffmpeg', 1, ['moov atom not found'])
    })
    await expect(withHwDecodeFallback(['-hwaccel', 'd3d11va'], other, log)).rejects.toThrow(/moov/)
    expect(other).toHaveBeenCalledTimes(1)
    const soft = vi.fn<() => Promise<never>>(async () => {
      throw new ToolError('ffmpeg', 1, CI_STDERR.split('\n'))
    })
    await expect(withHwDecodeFallback([], soft, log)).rejects.toThrow(/Device creation/)
    expect(soft).toHaveBeenCalledTimes(1)
    expect(hwDecodeDisabled()).toBeUndefined()
  })
})

describe('REELFORGE_HWACCEL=broken (test override)', () => {
  it('turns every -hwaccel into a device that cannot be created', async () => {
    vi.stubEnv('REELFORGE_HWACCEL', 'broken')
    const runProbe = vi.fn<Probe>(async () => undefined)
    expect(await probeHwDecode('ffmpeg-b', { platform: 'win32', runProbe })).toEqual({
      api: 'd3d11va',
    })
    expect(runProbe).not.toHaveBeenCalled()
    expect(await analysisHwaccelArgs('ffmpeg-b', 'win32')).toEqual([
      '-hwaccel',
      'dxva2',
      '-hwaccel_device',
      '99',
    ])
    expect(
      applyHwaccelOverride(['-hwaccel', 'd3d11va', '-i', 'a.mp4', '-i', 'b.mp4'], 'win32'),
    ).toEqual(['-hwaccel', 'dxva2', '-hwaccel_device', '99', '-i', 'a.mp4', '-i', 'b.mp4'])
    vi.stubEnv('REELFORGE_HWACCEL', '')
    expect(applyHwaccelOverride(['-hwaccel', 'd3d11va', '-i', 'a.mp4'])).toEqual([
      '-hwaccel',
      'd3d11va',
      '-i',
      'a.mp4',
    ])
  })
})
