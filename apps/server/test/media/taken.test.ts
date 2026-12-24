import { describe, expect, it } from 'vitest'
import { exifTaken, videoTaken } from '../../src/media/taken.ts'

/** The start of a photo whose camera notes hold this date (the least a camera writes). */
const photo = (date: string, little = true): Buffer => {
  const t = Buffer.alloc(64)
  const u16 = (v: number, o: number) => (little ? t.writeUInt16LE(v, o) : t.writeUInt16BE(v, o))
  const u32 = (v: number, o: number) => (little ? t.writeUInt32LE(v, o) : t.writeUInt32BE(v, o))
  t.write(little ? 'II' : 'MM', 0, 'latin1')
  u16(42, 2)
  u32(8, 4)
  u16(1, 8)
  u16(0x8769, 10)
  u16(4, 12)
  u32(1, 14)
  u32(26, 18)
  u16(1, 26)
  u16(0x9003, 28)
  u16(2, 30)
  u32(20, 32)
  u32(44, 36)
  t.write(date, 44, 'latin1')
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.from('Exif\0\0'), t])
}

describe('when a photo was taken', () => {
  it('reads the time of exposure in both byte orders', () => {
    expect(exifTaken(photo('2026:10:14 18:22:01'))).toBe('2026-10-14T18:22:01')
    expect(exifTaken(photo('2026:10:14 18:22:01', false))).toBe('2026-10-14T18:22:01')
  })

  it('knows none for a clock that was never set or a date that is none', () => {
    for (const d of ['0000:00:00 00:00:00', '2026:02:31 10:00:00', '1980:01:01 00:00:00'])
      expect(exifTaken(photo(d))).toBeUndefined()
    expect(exifTaken(photo('9999:01:01 00:00:00'))).toBeUndefined()
  })

  it('is not led astray by a damaged or strange file', () => {
    const whole = photo('2026:10:14 18:22:01')
    for (let n = 0; n < whole.length; n++)
      expect(() => exifTaken(whole.subarray(0, n))).not.toThrow()
    for (let i = 10; i < whole.length; i++) {
      const bad = Buffer.from(whole)
      bad[i] = 0xff
      expect(() => exifTaken(bad)).not.toThrow()
    }
    expect(exifTaken(Buffer.from('no notes in here'))).toBeUndefined()
  })
})

describe('when a video was taken', () => {
  it('as the clock there showed it, where the phone says so', () => {
    expect(
      videoTaken({
        'com.apple.quicktime.creationdate': '2026-10-14T18:22:01+0530',
        creation_time: '2026-10-14T12:52:01.000000Z',
      }),
    ).toBe('2026-10-14T18:22:01')
  })

  it('else from the time in Greenwich, or not at all', () => {
    const at = new Date('2026-10-14T12:52:01Z')
    expect(videoTaken({ creation_time: '2026-10-14T12:52:01.000000Z' })).toContain(
      `T${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
    )
    expect(videoTaken({ creation_time: '1904-01-01T00:00:00Z' })).toBeUndefined()
    expect(videoTaken({})).toBeUndefined()
  })
})
