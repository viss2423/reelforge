/** A long sound in pieces: joined, they are the sound itself, with real FFmpeg. */
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { newId, SOUND_LEAD, SOUND_PIECE, type Asset } from '@reelforge/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DataPaths } from '../../src/contracts.ts'
import { run } from '../../src/media/ffmpeg.ts'
import { soundPiece } from '../../src/media/soundPiece.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { realToolchain, tempDir } from '../helpers.ts'

const tools = await realToolchain()
const RATE = 48_000
const PIECE = (SOUND_PIECE / 1e6) * RATE
const SECONDS = 35

describe.skipIf(!tools)('soundPiece', () => {
  let paths: DataPaths
  let clean: () => Promise<void>
  beforeAll(async () => {
    const dir = await tempDir('piece')
    clean = dir.cleanup
    paths = { root: dir.dir, media: path.join(dir.dir, 'media') } as DataPaths
  })
  afterAll(() => clean?.())

  const pcm = async (file: string): Promise<Int16Array> => {
    const { stdout } = await run(
      tools!.ffmpeg,
      ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'],
      { captureStdout: true },
    )
    return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.byteLength >> 1)
  }
  /** A tone that never stops rising: every moment sounds different, and any gap is heard. */
  const song = async (mime: string, codec: string[]): Promise<Asset> => {
    const asset = { id: newId('a'), kind: 'audio', name: 'x', mime } as Asset
    await mkdir(assetDir(paths, asset.id), { recursive: true })
    const tone = `aevalsrc='0.5*sin(2*PI*(200*t+4*t*t))':s=44100:d=${SECONDS}`
    const out = ['-ac', '2', ...codec, '-y', assetFile(paths, asset, 'original')]
    await run(tools!.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', tone, ...out])
    return asset
  }

  it.each([
    ['audio/mpeg', ['-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3']],
    ['audio/ogg', ['-c:a', 'libvorbis', '-q:a', '5', '-f', 'ogg']],
  ])('%s: no gap, no click and no shift where pieces meet', async (mime, codec) => {
    const asset = await song(mime, codec)
    const d = { paths, ffmpeg: tools!.ffmpeg }
    const whole = await pcm(assetFile(paths, asset, 'original'))
    // As the phone does it: ten seconds of each, without the surroundings.
    const joined = new Int16Array(PIECE * 3)
    for (const i of [2, 0, 1]) {
      const from = i ? (SOUND_LEAD / 1e6) * RATE : 0
      const piece = await pcm(await soundPiece(d, asset, i))
      joined.set(piece.subarray(from, from + PIECE), i * PIECE)
    }
    const off = (from: number, to: number, shift = 0): number => {
      let most = 0
      for (let i = from; i < to; i++)
        most = Math.max(most, Math.abs(joined[i]! - whole[i + shift]!))
      return most
    }
    const usual = off(RATE, PIECE - RATE)
    expect(usual).toBeLessThan(900)
    for (const at of [PIECE, PIECE * 2]) {
      expect(off(at - RATE / 20, at + RATE / 20)).toBeLessThan(usual * 1.5 + 50)
      // Not even one sample early or late.
      const here = off(at, at + RATE)
      expect(here).toBeLessThan(off(at, at + RATE, 1))
      expect(here).toBeLessThan(off(at, at + RATE, -1))
    }
  })

  it('is silent after the end, is made once for many, and says when there is no sound', async () => {
    const d = { paths, ffmpeg: tools!.ffmpeg }
    const asset = await song('audio/mpeg', ['-c:a', 'libmp3lame', '-f', 'mp3'])
    const files = await Promise.all([3, 3, 9].map((i) => soundPiece(d, asset, i)))
    expect(files[0]).toBe(files[1])
    const [last, after] = await Promise.all([pcm(files[0]!), pcm(files[2]!)])
    const loud = (a: Int16Array) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(last.length).toBeGreaterThanOrEqual(PIECE)
    expect(loud(last.subarray(0, RATE * 4))).toBeGreaterThan(10_000)
    expect(loud(last.subarray(RATE * 6))).toBeLessThan(50)
    expect(loud(after)).toBeLessThan(50)
    const made = (await stat(files[0]!)).mtimeMs
    await soundPiece(d, asset, 3)
    expect((await stat(files[0]!)).mtimeMs).toBe(made)

    const none = { ...asset, id: newId('a') }
    await expect(soundPiece(d, none, 0)).rejects.toThrow('No such file')
    // Nothing is stuck afterwards.
    await expect(soundPiece(d, asset, 1)).resolves.toContain('1.mp4')
  })
})
