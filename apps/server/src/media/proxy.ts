/**
 * Editing proxies: ≤ 640 px on the long side, H.264 yuv420p at ~0.8 Mb/s (peak 1.2), GOP 30
 * without B-frames (a keyframe every second → fast seeking/scrubbing on phones), AAC 96k
 * 48 kHz stereo, `+faststart`, HDR tone-mapped to SDR BT.709, rotation baked in, VFR made
 * CFR. About 6.5 MB per minute: a phone on mobile data streams it comfortably.
 *
 * Measured on the reference host (Ryzen 7 8840U / 780M): 1080×1920 H.264 → ~6.5× realtime;
 * 2160×3840 HEVC 10-bit HLG → ~1.5× realtime (decode-bound; hardware decode is used for
 * sources above 1080p where it measurably helps — for 1080p the frame download costs more
 * than software decoding saves).
 *
 * Copying full 4K frames back from the GPU is most of that time, so where Vulkan video decode
 * works the frames are also shrunk on the GPU and only small ones are copied (see
 * {@link gpuScaleArgs}): a 20 s 2160×3840 HLG clip took 5–10 s instead of 16–27 s on a busy
 * RTX 4070 laptop. Any failure there falls back to the paths above.
 */
import { rename, rm } from 'node:fs/promises'
import { AUDIO_PROXY_MIN, type Asset } from '@reelforge/core'
import type { Toolchain } from '../contracts.ts'
import { FFMPEG_BASE, run } from './ffmpeg.ts'
import { gpuScale, hwaccelInputArgs, withHwDecodeFallback } from './hwdecode.ts'
import { BT709_TAGS, fitEven, proxyEncoders, tonemapFilter, type VideoEncoder } from './filters.ts'
import type { MediaInfo } from './probe.ts'

export const PROXY_MAX_LONG_SIDE = 640
/**
 * Long side of AI matte preview masks: the former proxy size. Gray masks compress to little,
 * and a soft edge upscaled from 640 px shows on the subject outline.
 */
export const MATTE_PREVIEW_LONG_SIDE = 960
/** Proxy audio bitrate (preview only; the export always reads the original). */
export const PROXY_AUDIO_BITRATE = '96k'
/** Pixel count above which hardware decoding pays off (see module docs). */
export const HW_DECODE_MIN_PIXELS = 1920 * 1080 * 1.5

/** 4:2:0 formats Vulkan decodes, and the layout their frames are downloaded in. */
const GPU_DOWNLOAD: Readonly<Record<string, string>> = { yuv420p: 'nv12', yuv420p10le: 'p010le' }

/** Filters that turn a decoded frame upright, as FFmpeg's own auto-rotation does. */
const UPRIGHT: Readonly<Record<number, string | undefined>> = {
  0: undefined,
  90: 'transpose=clock',
  180: 'hflip,vflip',
  270: 'transpose=cclock',
}

/**
 * Input args and leading filters that decode and shrink on the GPU (Vulkan), or undefined when
 * the source does not suit it. The GPU scales to twice the proxy size and the CPU does the last
 * halving, which keeps fine detail from shimmering. Hardware frames are not auto-rotated, so
 * the rotation is applied here and its metadata removed: a player would apply it again.
 */
export const gpuScaleArgs = (
  info: MediaInfo,
  size: { width: number; height: number },
): { input: string[]; filters: string[] } | undefined => {
  const download = GPU_DOWNLOAD[info.pixFmt ?? '']
  if (!download || info.mirrored || !(info.rotation in UPRIGHT)) return undefined
  if (info.videoCodec !== 'hevc' && info.videoCodec !== 'h264') return undefined
  if (!info.width || !info.height || info.width * info.height < HW_DECODE_MIN_PIXELS)
    return undefined
  const sideways = info.rotation % 180 !== 0
  const [w, h] = sideways ? [size.height, size.width] : [size.width, size.height]
  return {
    input: [
      '-xerror',
      '-init_hw_device',
      'vulkan=rf',
      '-filter_hw_device',
      'rf',
      '-hwaccel',
      'vulkan',
      '-hwaccel_output_format',
      'vulkan',
      '-noautorotate',
    ],
    filters: [
      `scale_vulkan=w=${w * 2}:h=${h * 2}`,
      'hwdownload',
      `format=${download}`,
      'sidedata=mode=delete:type=DISPLAYMATRIX',
      `scale=${w}:${h}:flags=bilinear`,
      ...(UPRIGHT[info.rotation] ? [UPRIGHT[info.rotation]!] : []),
    ],
  }
}

type GpuScale = NonNullable<ReturnType<typeof gpuScaleArgs>>

/** Toolchain with the optional platform extras detected by src/toolchain.ts. */
export type ToolchainExtras = Toolchain & { hwDecode?: string }

/** Builds the FFmpeg argv for a proxy encode with `encoder`. Pure (unit-tested). */
export const proxyArgs = (
  info: MediaInfo,
  input: string,
  output: string,
  encoder: VideoEncoder,
  /** Decode API (`d3d11va` → `-hwaccel d3d11va`) or the exact input args to use. */
  hwDecode?: string | readonly string[],
  windowsThreads?: number,
  /** Decode and shrink on the GPU instead (from {@link gpuScaleArgs}). */
  gpu?: GpuScale,
): string[] => {
  if (info.videoStreamIndex === undefined || !info.width || !info.height)
    throw new Error('proxy requires a video stream')
  const size = fitEven(info.width, info.height, PROXY_MAX_LONG_SIDE)
  const tonemap = tonemapFilter(info)
  const vf = [
    ...(gpu?.filters ?? [`scale=${size.width}:${size.height}:flags=bilinear`]),
    tonemap,
    'format=yuv420p',
    'setsar=1',
  ]
    .filter(Boolean)
    .join(',')
  const args = [...FFMPEG_BASE]
  // On busy Windows hosts below-normal processes can wait minutes for a slot.
  // Bound decoder, scale and software encoder work instead. One proxy runs at a time.
  if (windowsThreads)
    args.push(
      '-threads:v',
      String(windowsThreads),
      '-filter_threads',
      String(Math.min(windowsThreads, 2)),
    )
  if (gpu) args.push(...gpu.input)
  else if (hwDecode && info.width * info.height >= HW_DECODE_MIN_PIXELS)
    args.push(...(typeof hwDecode === 'string' ? ['-hwaccel', hwDecode] : hwDecode))
  args.push('-i', input, '-map', `0:${info.videoStreamIndex}`)
  if (info.audioStreamIndex !== undefined) args.push('-map', `0:${info.audioStreamIndex}`)
  args.push('-vf', vf, ...encoder.args)
  if (windowsThreads && encoder.name === 'libx264') args.push('-threads:v', String(windowsThreads))
  if (tonemap) args.push(...BT709_TAGS)
  // Constant frame rate for predictable seeking; cap high-speed footage at 60 fps.
  const fps = info.fps ?? 30
  if (fps > 60) args.push('-fps_mode', 'cfr', '-r', '60')
  else if (info.vfr && info.fpsRational) args.push('-fps_mode', 'cfr', '-r', info.fpsRational)
  // The fast AAC coder: proxy audio only feeds the preview, and the default two-loop coder
  // made the audio the slowest stream of a proxy job (a 60 s clip: ~5 s of AAC vs ~3 s for
  // decode + scale + GPU encode).
  if (info.audioStreamIndex !== undefined)
    args.push(
      '-c:a',
      'aac',
      '-aac_coder',
      'fast',
      '-b:a',
      PROXY_AUDIO_BITRATE,
      '-ar',
      '48000',
      '-ac',
      '2',
    )
  args.push(
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    '-progress',
    'pipe:1',
    '-nostats',
    output,
  )
  return args
}

export interface ProxyResult {
  encoder: string
  width: number
  height: number
}

/**
 * Encodes the proxy to `output` atomically (temp file + rename). Tries the verified GPU
 * encoder first and falls back to libx264 if it fails at runtime (driver hiccup, sessions
 * exhausted by a concurrent export).
 */
export const makeProxy = async (opts: {
  tools: ToolchainExtras
  info: MediaInfo
  input: string
  output: string
  signal: AbortSignal
  onProgress?: (fraction: number, etaUs?: number) => void
}): Promise<ProxyResult> => {
  const { tools, info, input, output, signal, onProgress } = opts
  const part = `${output}.part`
  const duration = info.duration ?? 0
  const encoders = proxyEncoders(tools)
  const windowsThreads =
    process.platform === 'win32' ? Math.max(1, Math.min(tools.cpuThreads, 3)) : undefined
  const encode = async (encoder: VideoEncoder, hw: readonly string[], gpu?: GpuScale) => {
    let started = false
    await rm(part, { force: true })
    try {
      await run(tools.ffmpeg, proxyArgs(info, input, part, encoder, hw, windowsThreads, gpu), {
        signal,
        lowPriority: windowsThreads === undefined,
        // A driver that hangs must not hold the only proxy slot forever.
        ...(gpu ? { timeoutMs: 30_000 + (duration / 1000) * 2 } : {}),
        onProgress: ({ outTimeUs, speed }) => {
          started ||= outTimeUs > 0
          if (!onProgress || duration <= 0) return
          const fraction = Math.min(1, outTimeUs / duration)
          const eta = speed && speed > 0 ? (duration - outTimeUs) / speed : undefined
          onProgress(fraction, eta)
        },
      })
    } catch (err) {
      // Failing before the first frame means the GPU path does not work on this host at all.
      if (gpu && !signal.aborted) gpuScale.failed(err, !started)
      throw err
    }
  }
  const proxySize = fitEven(info.width ?? 0, info.height ?? 0, PROXY_MAX_LONG_SIDE)
  const gpu = gpuScale.available(tools.hwDecode) ? gpuScaleArgs(info, proxySize) : undefined
  let lastError: unknown
  if (gpu) {
    try {
      await encode(encoders[0]!, [], gpu)
      await rename(part, output)
      return { encoder: encoders[0]!.name, ...proxySize }
    } catch (err) {
      await rm(part, { force: true })
      if (signal.aborted) throw err
    }
  }
  for (const encoder of encoders) {
    try {
      // A hardware-decode device failure retries this encoder with software decode.
      await withHwDecodeFallback(hwaccelInputArgs(tools.hwDecode), (hw) => encode(encoder, hw))
      await rename(part, output)
      return { encoder: encoder.name, ...proxySize }
    } catch (err) {
      await rm(part, { force: true })
      if (signal.aborted) throw err
      lastError = err
    }
  }
  throw lastError
}

/** A song has a proxy of its own: whole songs are too much for a phone to fetch and to hold. */
export const wantsAudioProxy = (a: Pick<Asset, 'kind' | 'duration'>): boolean =>
  a.kind === 'audio' && (a.duration ?? 0) > AUDIO_PROXY_MIN

/** FFmpeg options for sound as the preview reads it: AAC in MP4, its index in front. */
export const audioProxyArgs = (output: string, kbps = 128): string[] =>
  // prettier-ignore
  [
    '-map', '0:a:0', '-vn', '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', `${kbps}k`, '-ar', '48000',
    '-ac', '2', '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart',
    '-f', 'mp4', output,
  ]

/**
 * The sound of a file as AAC in MP4, which the preview reads in pieces of ten seconds (about
 * 120 kB) where an MP3 has to be fetched and decoded whole. The edit list keeps it in step
 * with the original to the sample; the export reads the original.
 */
export const makeAudioProxy = async (o: {
  ffmpeg: string
  input: string
  output: string
  signal?: AbortSignal
  /** Length of the sound (µs): a long one may take longer. */
  duration?: number | undefined
  /** Made ahead: gives way to everything else on the host. */
  lowPriority?: boolean
}): Promise<void> => {
  const part = `${o.output}.part`
  try {
    await run(o.ffmpeg, [...FFMPEG_BASE, '-i', o.input, ...audioProxyArgs(part)], {
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.lowPriority ? { lowPriority: true } : {}),
      // An hour takes 45 s on a quiet laptop; on a busy one it may take as long as it plays.
      timeoutMs: 120_000 + (o.duration ?? 0) / 1000,
    })
    await rename(part, o.output)
  } catch (err) {
    await rm(part, { force: true })
    throw err
  }
}
