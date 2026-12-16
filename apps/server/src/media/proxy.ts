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
 */
import { rename, rm } from 'node:fs/promises'
import type { Toolchain } from '../contracts.ts'
import { FFMPEG_BASE, run } from './ffmpeg.ts'
import { hwaccelInputArgs, withHwDecodeFallback } from './hwdecode.ts'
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
const HW_DECODE_MIN_PIXELS = 1920 * 1080 * 1.5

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
): string[] => {
  if (info.videoStreamIndex === undefined || !info.width || !info.height)
    throw new Error('proxy requires a video stream')
  const size = fitEven(info.width, info.height, PROXY_MAX_LONG_SIDE)
  const tonemap = tonemapFilter(info)
  const vf = [
    `scale=${size.width}:${size.height}:flags=bilinear`,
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
  if (hwDecode && info.width * info.height >= HW_DECODE_MIN_PIXELS)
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
  let lastError: unknown
  for (const encoder of encoders) {
    try {
      // A hardware-decode device failure retries this encoder with software decode.
      await withHwDecodeFallback(hwaccelInputArgs(tools.hwDecode), async (hw) => {
        await rm(part, { force: true })
        await run(tools.ffmpeg, proxyArgs(info, input, part, encoder, hw, windowsThreads), {
          signal,
          lowPriority: windowsThreads === undefined,
          onProgress: ({ outTimeUs, speed }) => {
            if (!onProgress || duration <= 0) return
            const fraction = Math.min(1, outTimeUs / duration)
            const eta = speed && speed > 0 ? (duration - outTimeUs) / speed : undefined
            onProgress(fraction, eta)
          },
        })
      })
      await rename(part, output)
      return { encoder: encoder.name, ...fitEven(info.width!, info.height!, PROXY_MAX_LONG_SIDE) }
    } catch (err) {
      await rm(part, { force: true })
      if (signal.aborted) throw err
      lastError = err
    }
  }
  throw lastError
}
