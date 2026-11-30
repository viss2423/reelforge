/**
 * Which export codecs the host can encode. Hosts report their FFmpeg's verified GPU encoders
 * and compiled-in CPU encoders (`/api/system`); hosts that predate `swEncoders` are assumed
 * to have all three CPU encoders.
 */
import type { ExportSettings } from '@reelforge/core'
import type { SystemInfo } from '@/api/schemas.ts'

type Codec = ExportSettings['codec']
type Encoders = Pick<SystemInfo, 'hwEncoders' | 'swEncoders'>

export interface CodecSupport {
  /** A CPU encoder for the codec is compiled in. */
  cpu: (codec: Codec) => boolean
  /** The codec can be exported at all (CPU or GPU). */
  any: (codec: Codec) => boolean
}

export const codecSupport = (sys: Encoders | undefined): CodecSupport => {
  const cpu = (c: Codec): boolean => !sys?.swEncoders || !!sys.swEncoders[c]
  return { cpu, any: (c) => cpu(c) || !!sys?.hwEncoders?.[c] }
}

/** The settings to export with: a remembered codec this host can't encode becomes H.264. */
export const encodableSettings = (chosen: ExportSettings, support: CodecSupport): ExportSettings =>
  support.any(chosen.codec) ? chosen : { ...chosen, codec: 'h264' }
