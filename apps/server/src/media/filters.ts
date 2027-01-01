/**
 * Shared FFmpeg filter/encoder fragments for derived media (proxies, thumbnails, posters).
 */
import type { Toolchain } from '../contracts.ts'
import type { MediaInfo } from './probe.ts'

/** The picture read by every subject model, whether decoded here or from the saved file. */
export const DECODE_SIDE = 640
export const SUBJECT_FILTER = `scale='if(gte(iw,ih),${DECODE_SIDE},-2)':'if(gte(iw,ih),-2,${DECODE_SIDE})':flags=area,format=rgb24`
export const SUBJECT_OUTPUT = ['-f', 'image2pipe', '-c:v', 'ppm', 'pipe:1'] as const

/** Fits (w,h) into `maxLong` on the long side, keeping aspect, both dimensions even. */
export const fitEven = (
  width: number,
  height: number,
  maxLong: number,
): { width: number; height: number } => {
  const scale = Math.min(1, maxLong / Math.max(width, height))
  const even = (n: number): number => Math.max(2, Math.round((n * scale) / 2) * 2)
  return { width: even(width), height: even(height) }
}

/**
 * HDR (HLG/PQ, usually 10-bit BT.2020 from phones) → SDR BT.709 tone mapping with zscale.
 * Applied AFTER downscaling so the expensive float conversion runs on few pixels.
 * Returns undefined for SDR sources.
 */
export const tonemapFilter = (
  info: Pick<MediaInfo, 'hdr' | 'colorTransfer' | 'colorPrimaries' | 'colorSpace' | 'colorRange'>,
): string | undefined => {
  if (!info.hdr) return undefined
  const tin = info.hdr === 'hlg' ? 'arib-std-b67' : 'smpte2084'
  const pin =
    info.colorPrimaries === 'bt2020' || !info.colorPrimaries ? 'bt2020' : info.colorPrimaries
  const min = info.colorSpace === 'bt2020c' ? 'bt2020c' : 'bt2020nc'
  const rin = info.colorRange === 'pc' ? 'full' : 'limited'
  return [
    `zscale=tin=${tin}:pin=${pin}:min=${min}:rin=${rin}:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=tonemap=hable:desat=0',
    'zscale=t=bt709:m=bt709:r=limited',
  ].join(',')
}

/** Output colour tags for SDR BT.709 (written when the source was HDR so players don't guess). */
export const BT709_TAGS: readonly string[] = [
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-colorspace',
  'bt709',
]

export interface VideoEncoder {
  name: string
  args: string[]
}

/** Proxy keyframe interval (frames): ≤ 1 s seeks at 30 fps, half the keyframes of GOP 15. */
export const PROXY_GOP = 30
/**
 * Proxy video bitrate: average / peak (kb/s). Proxies are streamed to phones on mobile data
 * (through Tailscale), so they are bitrate-capped rather than constant-quality: at 640 px
 * 0.8 Mb/s measured SSIM 0.962 at 640 px (0.981 for the former 960 px CQP proxy at 2.4×
 * the bytes) on a 4K phone clip; see docs/remote.md.
 */
export const PROXY_VIDEO_KBPS = { avg: 800, peak: 1200 } as const
const RATE = [
  '-b:v',
  `${PROXY_VIDEO_KBPS.avg}k`,
  '-maxrate',
  `${PROXY_VIDEO_KBPS.peak}k`,
  '-bufsize',
  `${PROXY_VIDEO_KBPS.peak * 2}k`,
]

/**
 * Proxy encoders in preference order: the GPU H.264 encoder that passed the startup test
 * encode, then libx264. Proxies are optimised for scrubbing over a slow link: GOP
 * {@link PROXY_GOP}, no B-frames, peak-capped VBR.
 */
export const proxyEncoders = (
  tools: Pick<Toolchain, 'hwEncoders' | 'cpuThreads'>,
): VideoEncoder[] => {
  const gop = ['-g', String(PROXY_GOP), '-bf', '0']
  const out: VideoEncoder[] = []
  const hw = tools.hwEncoders.h264
  if (hw === 'h264_amf')
    out.push({
      name: hw,
      args: [
        '-c:v',
        hw,
        '-usage',
        'transcoding',
        '-quality',
        'balanced',
        '-rc',
        'vbr_peak',
        ...RATE,
        ...gop,
      ],
    })
  else if (hw === 'h264_nvenc')
    out.push({ name: hw, args: ['-c:v', hw, '-preset', 'p4', '-rc', 'vbr', ...RATE, ...gop] })
  else if (hw === 'h264_qsv')
    out.push({ name: hw, args: ['-c:v', hw, '-preset', 'veryfast', ...RATE, ...gop] })
  else if (hw === 'h264_videotoolbox')
    out.push({ name: hw, args: ['-c:v', hw, ...RATE, '-realtime', '1', ...gop] })
  // VAAPI needs hwupload in the graph; proxies use libx264 there.
  out.push({
    name: 'libx264',
    args: [
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      // capped CRF: constant quality, but never above the peak rate
      '-crf',
      '25',
      '-maxrate',
      `${PROXY_VIDEO_KBPS.peak}k`,
      '-bufsize',
      `${PROXY_VIDEO_KBPS.peak * 2}k`,
      '-profile:v',
      'high',
      '-x264-params',
      `keyint=${PROXY_GOP}:min-keyint=${PROXY_GOP}:scenecut=0:bframes=0`,
    ],
  })
  return out
}
