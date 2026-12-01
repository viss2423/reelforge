import { readFile } from 'node:fs/promises'

/** Give each named upload its own bytes without changing the MP4 streams or timing. */
export const mp4Fixture = async (path: string, name: string, mimeType = 'video/mp4') => {
  const label = Buffer.from(name)
  const box = Buffer.alloc(8)
  box.writeUInt32BE(box.length + label.length)
  box.write('free', 4)
  return { name, mimeType, buffer: Buffer.concat([await readFile(path), box, label]) }
}
