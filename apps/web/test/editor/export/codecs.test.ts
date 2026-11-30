import { ExportSettings } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { codecSupport, encodableSettings } from '@/editor/export/codecs.ts'

const settings = ExportSettings.parse({ codec: 'av1' })

describe('export codec support', () => {
  it('offers every codec when the host does not report CPU encoders (older hosts)', () => {
    const s = codecSupport({})
    expect(['h264', 'hevc', 'av1'].every((c) => s.any(c as 'h264') && s.cpu(c as 'h264'))).toBe(
      true,
    )
    expect(codecSupport(undefined).any('av1')).toBe(true)
  })

  it('disables a codec this FFmpeg has neither a CPU nor a GPU encoder for', () => {
    const s = codecSupport({ swEncoders: { h264: 'libx264', hevc: 'libx265' }, hwEncoders: {} })
    expect(s.any('av1')).toBe(false)
    expect(s.cpu('av1')).toBe(false)
    expect(s.any('hevc')).toBe(true)
    expect(encodableSettings(settings, s).codec).toBe('h264')
  })

  it('a verified GPU encoder makes the codec exportable without a CPU one', () => {
    const s = codecSupport({ swEncoders: { h264: 'libx264' }, hwEncoders: { av1: 'av1_amf' } })
    expect(s.any('av1')).toBe(true)
    expect(s.cpu('av1')).toBe(false)
    expect(encodableSettings(settings, s)).toBe(settings)
  })
})
