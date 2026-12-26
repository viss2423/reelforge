/**
 * When a photo or video was taken, as the clock on the wall showed it there: the order in which
 * things happened, and the date somebody would write on the album. Only the time is read; where
 * it was taken is left alone, and nothing of it leaves the host.
 */
import { open } from 'node:fs/promises'
import type { Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { assetFile } from '../paths.ts'

/** The camera writes its notes near the start of the file. */
const HEAD = 1024 * 1024
const EXIF = Buffer.from('Exif\0\0', 'latin1')
const EXIF_IFD = 0x8769
const TAKEN = 0x9003
const ORIENTATION = 0x0112

/** `YYYY-MM-DDTHH:MM:SS` out of its numbers; undefined for a clock that was never set. */
const wallClock = (text: string): string | undefined => {
  const m = /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(text)
  if (!m) return undefined
  const [, y, mo, d, h, mi, s] = m
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`
  const at = new Date(`${iso}Z`)
  // "2026-02-31" and "0000:00:00" are no dates.
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 19) !== iso) return undefined
  const year = Number(y)
  return year >= 1990 && at.getTime() < Date.now() + 2 * 86_400_000 ? iso : undefined
}

/** The time of exposure in the camera's notes (EXIF) of a JPEG, HEIC, WebP or PNG. Pure. */
export const exifTaken = (file: Buffer): string | undefined => {
  for (let at = file.indexOf(EXIF); at >= 0; at = file.indexOf(EXIF, at + 1)) {
    const found = readNotes(file.subarray(at + EXIF.length))
    if (found) return found
  }
  return undefined
}

/**
 * How the camera was held, as its notes have it: 1 (upright) to 8. From 5 on the picture lies on
 * its side in the file, and everything that shows it turns it. Pure.
 */
export const exifOrientation = (file: Buffer): number => {
  for (let at = file.indexOf(EXIF); at >= 0; at = file.indexOf(EXIF, at + 1)) {
    const notes = openNotes(file.subarray(at + EXIF.length))
    if (!notes) continue
    const e = notes.entry(notes.u32(4), ORIENTATION)
    const v = e === undefined ? 1 : notes.u16(e + 8)
    return v >= 1 && v <= 8 ? v : 1
  }
  return 1
}

const openNotes = (t: Buffer) => {
  if (t.length < 8) return undefined
  const order = t.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return undefined
  const u16 = (o: number): number => (order === 'II' ? t.readUInt16LE(o) : t.readUInt16BE(o))
  const u32 = (o: number): number => (order === 'II' ? t.readUInt32LE(o) : t.readUInt32BE(o))
  if (u16(2) !== 42) return undefined
  /** Where the entry of a tag is in the list at `o`. */
  const entry = (o: number, tag: number): number | undefined => {
    if (o + 2 > t.length) return undefined
    const n = u16(o)
    for (let i = 0; i < n; i++) {
      const e = o + 2 + 12 * i
      if (e + 12 > t.length) return undefined
      if (u16(e) === tag) return e
    }
    return undefined
  }
  return { u16, u32, entry }
}

const readNotes = (t: Buffer): string | undefined => {
  const notes = openNotes(t)
  if (!notes) return undefined
  const { u32, entry } = notes
  const more = entry(u32(4), EXIF_IFD)
  const taken = more === undefined ? undefined : entry(u32(more + 8), TAKEN)
  if (taken === undefined) return undefined
  const from = u32(taken + 8)
  return from + 19 <= t.length ? wallClock(t.toString('latin1', from, from + 19)) : undefined
}

/** The start of a photo, where the camera's notes are. */
export const photoHead = async (file: string): Promise<Buffer> => {
  const f = await open(file, 'r')
  try {
    const head = Buffer.alloc(HEAD)
    const { bytesRead } = await f.read(head, 0, HEAD, 0)
    return head.subarray(0, bytesRead)
  } finally {
    await f.close()
  }
}

export const photoTaken = async (file: string): Promise<string | undefined> =>
  exifTaken(await photoHead(file))

/** From the tags of a video: an iPhone notes the local time, others the time in Greenwich. Pure. */
export const videoTaken = (tags: Readonly<Record<string, string>> = {}): string | undefined => {
  const local = tags['com.apple.quicktime.creationdate']
  if (local) return wallClock(local)
  const utc = new Date(tags.creation_time ?? NaN)
  if (Number.isNaN(utc.getTime())) return undefined
  // The host stands where its owner lives.
  const here = new Date(utc.getTime() - utc.getTimezoneOffset() * 60_000)
  return wallClock(here.toISOString())
}

/** The photos from before their time was read, one after the other. */
export const backfillTaken = async (
  assets: readonly Asset[],
  paths: DataPaths,
  found: (id: string, taken: string) => void,
): Promise<void> => {
  for (const a of assets) {
    if (a.kind !== 'image' || a.taken) continue
    // oxlint-disable-next-line no-await-in-loop
    const taken = await photoTaken(assetFile(paths, a, 'original')).catch(() => undefined)
    if (taken) found(a.id, taken)
  }
}
