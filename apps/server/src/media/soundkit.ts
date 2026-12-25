/** The sound effects of Auto edit as an asset, there from the first start on. */
import { access, mkdir, rename, writeFile } from 'node:fs/promises'
import {
  SOUND_KIT_DURATION,
  SOUND_KIT_ID,
  soundKitWav,
  type Asset,
  type JobKind,
} from '@reelforge/core'
import { assetDir, assetFile } from '../paths.ts'
import type { DataPaths, Store } from '../contracts.ts'

export const ensureSoundKit = async (
  paths: DataPaths,
  store: Pick<Store, 'getAsset' | 'putAsset'>,
  enqueue: (kind: JobKind, payload: { assetId: string }, o: { assetId: string }) => unknown,
): Promise<void> => {
  const known = store.getAsset(SOUND_KIT_ID)
  const asset: Asset = known ?? {
    id: SOUND_KIT_ID,
    kind: 'audio',
    name: 'Sound effects.wav',
    size: 0,
    mime: 'audio/wav',
    createdAt: new Date().toISOString(),
    duration: SOUND_KIT_DURATION,
    hasAudio: true,
    hasVideo: false,
    proxy: 'pending',
    thumbnails: 'pending',
    waveform: 'pending',
  }
  const file = assetFile(paths, asset, 'original')
  const there = await access(file).then(
    () => true,
    () => false,
  )
  if (known && there) return
  const wav = soundKitWav()
  await mkdir(assetDir(paths, SOUND_KIT_ID), { recursive: true })
  await writeFile(`${file}.part`, wav)
  await rename(`${file}.part`, file)
  if (known) return
  store.putAsset({ ...asset, size: wav.length })
  enqueue('probe', { assetId: SOUND_KIT_ID }, { assetId: SOUND_KIT_ID })
}
