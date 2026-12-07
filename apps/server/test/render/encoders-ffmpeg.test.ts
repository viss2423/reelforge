/**
 * Every hardware encoder's tuned args must be options the real FFmpeg accepts. The startup
 * test encode only proves the encoder runs with its defaults, so a misspelt private option
 * (`-spatial_aq` for NVENC's `-spatial-aq`) passed it and then failed every real export,
 * which silently fell back to the CPU. This runs `ffmpeg -h encoder=<name>`, which works
 * without the GPU, for each family this FFmpeg build has.
 */
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { hardwareEncoder, type EncodeTarget } from '../../src/render/encoders.ts'
import { FFMPEG, ffmpegAvailable } from './harness.ts'

const help = (topic: string): string => {
  try {
    // `-h full` is several MB; Windows builds print CRLF.
    return execFileSync(FFMPEG, ['-hide_banner', '-h', topic], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }).replace(/\r\n/g, '\n')
  } catch {
    return ''
  }
}

/** `-name` tokens at the start of option lines in FFmpeg's help output. */
const optionNames = (text: string): Set<string> =>
  new Set([...text.matchAll(/^\s+-([\w-]+)\s/gm)].map((m) => m[1]!))

/** Options every encoder takes (AVCodecContext) plus the CLI's own per-stream options. */
const genericOptions = (): Set<string> => {
  const full = help('full')
  const start = full.indexOf('AVCodecContext AVOptions:')
  // The section runs to the next unindented header line.
  const next = start < 0 ? null : /\n\S/.exec(full.slice(start + 1))
  const end = next ? start + 1 + next.index : full.length
  const ctx = start < 0 ? new Set<string>() : optionNames(full.slice(start, end))
  return new Set([...ctx, 'tag', 'pix_fmt'])
}

const ENCODERS = ['nvenc', 'amf', 'qsv'].flatMap((f) =>
  ['h264', 'hevc', 'av1'].map((c) => `${c}_${f}`),
)

const TARGETS: EncodeTarget[] = [
  { width: 1080, height: 1920, fps: 30, quality: 'high', codec: 'h264' },
  { width: 1080, height: 1920, fps: 30, quality: 'max', codec: 'hevc', preview: false },
  { width: 540, height: 960, fps: 30, quality: 'draft', codec: 'av1', preview: true },
]

describe.skipIf(!ffmpegAvailable())('hardware encoder args vs. the real FFmpeg', () => {
  const generic = genericOptions()

  it.each(ENCODERS)('%s: every option exists', (encoder) => {
    const text = help(`encoder=${encoder}`)
    // Not in this build: "Unknown encoder" (FFmpeg 7+) or "Codec … is not recognized" (6.x)
    // instead of the encoder's own "Encoder h264_amf [...]" header.
    if (!new RegExp(`^Encoder ${encoder} \\[`, 'm').test(text)) return
    const allowed = new Set([...generic, ...optionNames(text)])
    for (const t of TARGETS) {
      const pick = hardwareEncoder(encoder, { ...t, codec: encoder.split('_')[0] as never })
      expect(pick).toBeDefined()
      const opts = pick!.args
        .filter((a) => /^-[a-z]/i.test(a))
        .map((a) => a.slice(1).replace(/:[a-z]$/, ''))
      for (const o of opts) expect(allowed, `${encoder} -${o}`).toContain(o)
    }
  })
})
