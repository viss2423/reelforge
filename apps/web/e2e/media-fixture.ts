import { readFile } from 'node:fs/promises'

/** Give each named upload its own bytes without changing the MP4 streams or timing. */
export const mp4Fixture = async (path: string, name: string, mimeType = 'video/mp4') => {
  const label = Buffer.from(name)
  const box = Buffer.alloc(8)
  box.writeUInt32BE(box.length + label.length)
  box.write('free', 4)
  return { name, mimeType, buffer: Buffer.concat([await readFile(path), box, label]) }
}

/** A short silent mono WAV the browser can decode (stands in for the 30 s preview clip). */
export const silentWav = (seconds = 2, rate = 8000): Buffer => {
  const n = seconds * rate
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + n * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(n * 2, 40)
  return b
}
