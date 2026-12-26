/**
 * Ten seconds of a long sound, for the preview on a phone.
 *
 * A song just added has no light version yet (media/proxy.ts), and making one takes from some
 * seconds to minutes, for a mix of an hour or on a busy laptop. A phone cannot play the original
 * meanwhile: it would have to fetch and decode it whole, over 1 GB for an hour. So it asks for just
 * the pieces it is about to play. Measured on a laptop three quarters busy: 0.6 s for one of a song
 * of seven minutes (3.5 s for its light version), 1.0 to 1.5 s from the middle of an hour of MP3
 * (44 s).
 */
import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { SOUND_LEAD, SOUND_PIECE, type Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { assetDir, assetFile } from '../paths.ts'
import { FFMPEG_BASE, run } from './ffmpeg.ts'
import { audioProxyArgs } from './proxy.ts'

/** A phone asks for what it plays now and for what comes next. */
const AT_ONCE = 2

const making = new Map<string, Promise<string>>()
const queue: (() => void)[] = []
let running = 0

const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
  if (running >= AT_ONCE) await new Promise<void>((go) => queue.push(go))
  else running++
  try {
    return await work()
  } finally {
    const next = queue.shift()
    if (next) next()
    else running--
  }
}

/** Decoded and thrown away (µs): after a jump into an MP3 the first frames come out damaged. */
const RUN_UP = 1_000_000
/**
 * An Ogg file is decoded from its start up to here (µs): after a jump FFmpeg can be up to 10 ms off
 * (6 of 183 places in six songs), which is heard where two pieces meet. At one minute that takes
 * half a second longer, at seven minutes two.
 */
const NO_JUMP = 600_000_000

/** FFmpeg argv of a piece with its surroundings; silence after the end of the sound. */
const pieceArgs = (input: string, index: number, output: string, ogg: boolean): string[] => {
  const lead = index > 0 ? SOUND_LEAD : 0
  const from = index * SOUND_PIECE - lead
  const whole = ogg && from <= NO_JUMP
  const early = whole ? from : Math.min(from, RUN_UP)
  const length = lead + SOUND_PIECE + SOUND_LEAD
  const s = (us: number): string => String(us / 1e6)
  // Its timestamps can be some milliseconds off in places too: the samples are counted.
  const count = whole ? 'asetpts=round(N/SR/TB),' : ''
  // prettier-ignore
  return [
    ...FFMPEG_BASE,
    '-ss', s(from - early), '-t', s(early + length), '-i', input,
    '-af', `${count}apad=whole_dur=${s(early + length)}`, '-ss', s(early), '-t', s(length),
    // More than a light version has: drum hits come out as exact as there, which reads them on.
    ...audioProxyArgs(output, 192),
  ]
}

const pieces = (paths: DataPaths, id: string) => path.join(assetDir(paths, id), 'sound')

/** The light version is there: nobody asks for these again. One being sent just now may stay. */
export const dropPieces = (paths: DataPaths, id: string): Promise<void> =>
  rm(pieces(paths, id), { recursive: true, force: true }).catch(() => undefined)

/** The file of piece `index`, made when it is first asked for and kept with the asset. */
export const soundPiece = (
  d: { paths: DataPaths; ffmpeg: string },
  asset: Asset,
  index: number,
): Promise<string> => {
  const dir = pieces(d.paths, asset.id)
  const out = path.join(dir, `${index}.mp4`)
  if (existsSync(out)) return Promise.resolve(out)
  const begun = making.get(out)
  if (begun) return begun
  const job = inTurn(async () => {
    const part = `${out}.part`
    await mkdir(dir, { recursive: true })
    try {
      const input = assetFile(d.paths, asset, 'original')
      const ogg = /ogg|opus/i.test(`${asset.mime} ${path.extname(asset.name)}`)
      await run(d.ffmpeg, pieceArgs(input, index, part, ogg), { timeoutMs: 60_000 })
      await rename(part, out)
      return out
    } catch (err) {
      await rm(part, { force: true })
      throw err
    }
  }).finally(() => making.delete(out))
  making.set(out, job)
  return job
}
