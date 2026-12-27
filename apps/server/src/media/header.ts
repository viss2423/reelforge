/**
 * What a photo is, read from its own first bytes. Starting ffprobe takes seconds on a computer
 * that is busy, for a few numbers. Everything unusual is left to it: undefined.
 */
import { exifOrientation } from './taken.ts'
import type { MediaInfo } from './probe.ts'

const still = (
  codec: string,
  w: number,
  h: number,
  pixFmt: string,
  turned: boolean,
): MediaInfo | undefined =>
  w && h
    ? {
        kind: 'image',
        rotation: 0,
        vfr: false,
        hasVideo: false,
        hasAudio: false,
        startTime: 0,
        codedWidth: w,
        codedHeight: h,
        width: turned ? h : w,
        height: turned ? w : h,
        videoStreamIndex: 0,
        videoCodec: codec,
        pixFmt,
        bitDepth: 8,
      }
    : undefined

/** How much larger the light is kept than the two colours, across and down. */
const JPEG_COLOURS: Record<string, string> = {
  '2 2': 'yuvj420p',
  '2 1': 'yuvj422p',
  '1 1': 'yuvj444p',
}

const jpeg = (b: Buffer): MediaInfo | undefined => {
  let size: { w: number; h: number; pixFmt: string } | undefined
  for (let at = 2; at + 4 <= b.length;) {
    if (b[at] !== 0xff) return undefined
    const mark = b[at + 1]!
    // Any number of them may stand before a mark.
    if (mark === 0xff) {
      at++
      continue
    }
    // Here the picture itself begins.
    if (mark === 0xda) {
      return size && still('mjpeg', size.w, size.h, size.pixFmt, exifOrientation(b) >= 5)
    }
    const n = b.readUInt16BE(at + 2)
    // Baseline and progressive, as cameras and phones write them, in 8 bits.
    if (mark >= 0xc0 && mark <= 0xc2) {
      if (size || at + 2 + n > b.length || n !== 17 || b[at + 4] !== 8) return undefined
      const [light, blue, red] = [11, 14, 17].map((o) => b[at + o]!) as [number, number, number]
      const pixFmt =
        blue === red
          ? JPEG_COLOURS[`${(light >> 4) / (blue >> 4)} ${(light & 15) / (blue & 15)}`]
          : undefined
      if (!pixFmt) return undefined
      size = { w: b.readUInt16BE(at + 7), h: b.readUInt16BE(at + 5), pixFmt }
    } else if (mark >= 0xc3 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xcc) return undefined
    // Colours of another kind (CMYK, RGB) are said here.
    else if (mark === 0xee && b.toString('latin1', at + 4, at + 9) === 'Adobe') {
      if (b[at + 15] !== 1) return undefined
    }
    at += 2 + n
  }
  return undefined
}

/** By the kind of its colours, for 8 bits. */
const PNG_COLOURS: Record<number, string> = {
  0: 'gray',
  2: 'rgb24',
  3: 'pal8',
  4: 'ya8',
  6: 'rgba',
}

const png = (b: Buffer): MediaInfo | undefined => {
  if (b.length < 33 || b.toString('latin1', 12, 16) !== 'IHDR' || b[24] !== 8) return undefined
  const pixFmt = PNG_COLOURS[b[25]!]
  for (let at = 33; at + 12 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const type = b.toString('latin1', at + 4, at + 8)
    // Turned (whether FFmpeg minds that is up to its version), moving, or in colours of its own.
    if (type === 'eXIf' || type === 'acTL' || type === 'cICP') return undefined
    if (type === 'IEND')
      return pixFmt
        ? still('png', b.readUInt32BE(16), b.readUInt32BE(20), pixFmt, false)
        : undefined
  }
  // The note may also stand at the very end, which is not in here.
  return undefined
}

/** `b`: the start of the file. Pure (compared with ffprobe in the tests). */
export const photoFromHeader = (b: Buffer): MediaInfo | undefined => {
  try {
    if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) return jpeg(b)
    if (b.toString('latin1', 1, 4) === 'PNG') return png(b)
  } catch {
    // Not as it should be: ffprobe says what it makes of it.
  }
  return undefined
}
