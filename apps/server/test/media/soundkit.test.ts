import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SOUND_KIT_ID, soundKitWav, type Asset } from '@reelforge/core'
import { ensureSoundKit } from '../../src/media/soundkit.ts'
import { assetFile } from '../../src/paths.ts'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'rf-kit-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('ensureSoundKit', () => {
  it('stores the effects once and brings a lost file back', async () => {
    const paths = { media: dir } as never
    const kept = new Map<string, Asset>()
    const store = {
      getAsset: (id: string) => kept.get(id),
      putAsset: (a: Asset) => void kept.set(a.id, a),
    } as never
    const enqueue = vi.fn<() => void>()
    await ensureSoundKit(paths, store, enqueue)
    await ensureSoundKit(paths, store, enqueue)
    expect(enqueue).toHaveBeenCalledTimes(1)
    const a = kept.get(SOUND_KIT_ID)!
    const file = assetFile(paths, a, 'original')
    expect((await readFile(file)).length).toBe(a.size)
    await rm(file)
    await ensureSoundKit(paths, store, enqueue)
    expect(new Uint8Array(await readFile(file))).toEqual(soundKitWav())
    expect(enqueue).toHaveBeenCalledTimes(1)
  })
})
