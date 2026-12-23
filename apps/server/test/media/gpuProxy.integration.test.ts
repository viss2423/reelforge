/**
 * The GPU decode-and-shrink path of large proxies must look exactly like the standard one:
 * same size, same way up, same tone-mapped colours. On a host without Vulkan video decode the
 * same assertions check that its failure falls back to the standard path.
 */
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { run } from '../../src/media/ffmpeg.ts'
import { gpuScale, resetHwDecodeForTests } from '../../src/media/hwdecode.ts'
import { probeFile, type MediaInfo } from '../../src/media/probe.ts'
import { gpuScaleArgs, makeProxy, type ToolchainExtras } from '../../src/media/proxy.ts'
import { lavfi, realToolchain, tempDir } from '../helpers.ts'

const tools = await realToolchain()
const signal = new AbortController().signal

describe.skipIf(!tools)('GPU-scaled proxies', () => {
  const t = tools!
  let dir: string
  let cleanup: () => Promise<void>
  const file = (name: string): string => path.join(dir, name)

  beforeAll(async () => {
    ;({ dir, cleanup } = await tempDir('rf-gpu-proxy-'))
    // 4K 10-bit HLG with a different colour in every quarter: any turn or flip shows.
    await lavfi(
      t,
      file('0.mp4'),
      [
        '-f',
        'lavfi',
        '-i',
        [
          'color=0x202020:s=3840x2160:r=10:d=1',
          'drawbox=w=1920:h=1080:color=0xA03030:t=fill',
          'drawbox=x=1920:w=1920:h=1080:color=0x30A030:t=fill',
          'drawbox=y=1080:w=1920:h=1080:color=0x3030A0:t=fill',
        ].join(','),
      ],
      [
        '-c:v',
        'libx265',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p10le',
        '-tag:v',
        'hvc1',
        '-x265-params',
        'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc',
      ],
    )
    await Promise.all(
      [90, 180, 270].map((deg) =>
        run(t.ffmpeg, [
          '-v',
          'error',
          '-y',
          '-display_rotation',
          String(-deg),
          '-i',
          file('0.mp4'),
          '-c',
          'copy',
          file(`${deg}.mp4`),
        ]),
      ),
    )
  }, 60_000)
  afterAll(async () => cleanup())
  afterEach(() => {
    vi.restoreAllMocks()
    resetHwDecodeForTests()
  })

  /** Mean colour of the four quarters. */
  const quarters = async (video: string): Promise<number[]> => [
    ...(
      await run(
        t.ffmpeg,
        [
          '-v',
          'error',
          '-i',
          video,
          '-frames:v',
          '1',
          '-vf',
          'scale=2:2:flags=area',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          '-',
        ],
        { captureStdout: true },
      )
    ).stdout,
  ]

  it.each([0, 90, 180, 270])(
    'matches the standard proxy for footage turned %i°',
    async (deg) => {
      const input = file(`${deg}.mp4`)
      const info = await probeFile(t.ffprobe, input)
      expect(info.rotation).toBe(deg)
      const host: ToolchainExtras = { ...t, hwDecode: 'd3d11va' }
      await makeProxy({ tools: host, info, input, output: file('gpu.mp4'), signal })
      vi.spyOn(gpuScale, 'available').mockReturnValue(false)
      await makeProxy({ tools: host, info, input, output: file('std.mp4'), signal })

      const [gpu, std] = await Promise.all(
        ['gpu.mp4', 'std.mp4'].map((f) => probeFile(t.ffprobe, file(f))),
      )
      // Turned pixels plus leftover rotation metadata would play sideways.
      expect(gpu).toMatchObject({ width: std!.width, height: std!.height, rotation: 0 })
      expect(gpu!.duration).toBe(std!.duration)
      const [a, b] = await Promise.all([quarters(file('gpu.mp4')), quarters(file('std.mp4'))])
      expect(Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))).toBeLessThanOrEqual(4)
    },
    60_000,
  )

  it('stops trying for the session when the GPU path cannot start', async () => {
    const input = file('0.mp4')
    const info = await probeFile(t.ffprobe, input)
    const real = gpuScaleArgs(info, { width: 640, height: 360 })!
    expect(real.input).toContain('vulkan')
    expect(gpuScale.available('d3d11va')).toBe(true)
    gpuScale.failed(new Error('no device'), true)
    expect(gpuScale.available('d3d11va')).toBe(false)
  })

  it('leaves small, mirrored and unusual sources to the standard path', async () => {
    const info = await probeFile(t.ffprobe, file('0.mp4'))
    const size = { width: 640, height: 360 }
    const not = (over: Partial<MediaInfo>) =>
      expect(gpuScaleArgs({ ...info, ...over }, size)).toBeUndefined()
    not({ width: 1920, height: 1080 })
    not({ mirrored: true })
    not({ videoCodec: 'prores' })
    not({ pixFmt: 'yuv422p10le' })
    expect(gpuScale.available(undefined)).toBe(false)
  })
})
