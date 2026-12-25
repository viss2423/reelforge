/**
 * Which colours a photo's numbers stand for. Phones write Display P3 with a profile that says so;
 * the profile is read here, since not every FFmpeg build can.
 */
import { open } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'

/** Where the profile is: JPEG, PNG, WebP and HEIF have it before the picture. */
const HEAD = 1024 * 1024
/** Every ICC profile has this at byte 36. */
const MARK = 'acsp'

/** The three primaries of Display P3 as profiles give them (XYZ, adapted to D50). */
const DISPLAY_P3 = {
  rXYZ: [0.5151, 0.2412, -0.0011],
  gXYZ: [0.292, 0.6922, 0.0419],
  bXYZ: [0.1571, 0.0666, 0.7841],
} as const

/** PNG keeps its profile compressed: a name, two zeros, then the data. */
const fromPng = (head: Buffer): Buffer | undefined => {
  const at = head.indexOf('iCCP')
  if (at < 4) return undefined
  const chunk = head.subarray(at + 4, at + 4 + head.readUInt32BE(at - 4))
  return inflateSync(chunk.subarray(chunk.indexOf(0) + 2))
}

/** Whether an ICC profile is the one of Display P3. Pure (unit-tested). */
export const isDisplayP3 = (profile: Buffer): boolean => {
  const count = profile.readUInt32BE(128)
  const tags = new Map<string, number>()
  for (let i = 0; i < Math.min(count, 100); i++) {
    const at = 132 + i * 12
    tags.set(profile.toString('latin1', at, at + 4), profile.readUInt32BE(at + 4))
  }
  return Object.entries(DISPLAY_P3).every(([tag, xyz]) => {
    const at = tags.get(tag)
    return (
      at !== undefined &&
      xyz.every((v, k) => Math.abs(profile.readInt32BE(at + 8 + k * 4) / 65_536 - v) < 0.006)
    )
  })
}

/** True for a picture in Display P3; false for sRGB, no profile, and what cannot be read. */
export const inDisplayP3 = async (file: string): Promise<boolean> => {
  const h = await open(file, 'r')
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(HEAD), 0, HEAD, 0)
    const head = buffer.subarray(0, bytesRead)
    const data = head.toString('latin1', 1, 4) === 'PNG' ? fromPng(head) : head
    const at = data ? data.indexOf(MARK) : -1
    return !!data && at >= 36 && isDisplayP3(data.subarray(at - 36))
  } catch {
    return false
  } finally {
    await h.close()
  }
}
