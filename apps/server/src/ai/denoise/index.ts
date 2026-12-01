/**
 * `denoise` job ("Clean voice"): AI speech enhancement of an asset's audio with
 * DeepFilterNet3 (dfn.ts), rendered once to `voice-clean.flac` next to the original.
 * Clips opt in with `audio.cleanVoice`; the export then plays this file instead of the
 * asset's own track (core compile/audio.ts), so the edit is non-destructive and undoable,
 * and the original stays untouched.
 *
 * FFmpeg decodes to 48 kHz mono float → worker thread (STFT + the three ONNX graphs on the
 * CPU) → raw float temp file → FFmpeg FLAC encode → atomic rename. Decode and enhancement
 * overlap with bounded memory.
 * Cached on `asset.cleanVoice`; reruns with the same settings are no-ops unless `force`.
 */
import { createWriteStream, existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import { Worker } from 'node:worker_threads'
import type { Asset, AssetCleanVoice } from '@reelforge/core'
import type { DataPaths, JobContext, JobDefinition } from '../../contracts.ts'
import { readMediaInfo } from '../../media/probe.ts'
import { assetDir } from '../../paths.ts'
import { cacheOnAsset, FF_BASE, resolveAsset, streamPcm } from '../media.ts'
import { DenoisePayloadSchema, parsePayload } from '../payloads.ts'
import { CancelledError, runChecked } from '../proc.ts'
import { BLOCK, HOP, SR } from './dfn.ts'
import { findDfnModel, type DfnModel } from './infer.ts'
import type { DenoiseWorkerIn, DenoiseWorkerOut } from './worker.ts'

export const CLEAN_VOICE_MODEL = 'deepfilternet3'
/** Allow one complete inference block and its lookahead before waiting for output. */
const MAX_AHEAD = BLOCK * HOP + SR

export const cleanVoiceFile = (paths: DataPaths, assetId: string): string =>
  path.join(assetDir(paths, assetId), 'voice-clean.flac')

/** Path of a ready clean-voice rendering (`CompileContext.resolveCleanVoice`). */
export const readyCleanVoice = (paths: DataPaths, asset: Asset | undefined): string | undefined => {
  if (asset?.cleanVoice?.status !== 'ready') return undefined
  const f = cleanVoiceFile(paths, asset.id)
  return existsSync(f) ? f : undefined
}

export interface EnhanceOptions {
  ffmpeg: string
  file: string
  model: DfnModel
  /** Raw float32 mono 48 kHz output. */
  output: string
  attenLimitDb?: number
  channels?: number
  threads?: number
  signal?: AbortSignal
  onTime?: (us: number) => void
}

/** Decode → worker → raw float file. Resolves with the number of samples written. */
export const enhanceToRaw = async (o: EnhanceOptions): Promise<number> => {
  const worker = new Worker(new URL('./worker.ts', import.meta.url))
  const out = createWriteStream(o.output)
  const saved = finished(out, { cleanup: true })
  let sent = 0
  let written = 0
  let resume: (() => void) | undefined
  const done = new Promise<void>((resolve, reject) => {
    worker.on('message', (msg: DenoiseWorkerOut) => {
      if (msg.type === 'pcm') {
        out.write(Buffer.from(msg.data.buffer, msg.data.byteOffset, msg.data.byteLength), (err) => {
          if (err) return
          written += msg.data.length
          if (sent - written < MAX_AHEAD) {
            resume?.()
            resume = undefined
          }
        })
      } else if (msg.type === 'done') resolve()
      else reject(new Error(`clean voice failed: ${msg.message}`))
    })
    worker.once('error', reject)
    worker.once('exit', (code) => reject(new Error(`clean-voice worker exited (${code})`)))
  })
  const processed = Promise.race([done, saved])
  processed.catch(() => undefined)
  const onAbort = (): void => void worker.terminate()
  o.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const init: DenoiseWorkerIn = {
      type: 'init',
      model: o.model,
      threads: o.threads ?? Math.max(1, Math.floor(os.availableParallelism() / 4)),
      ...(o.attenLimitDb !== undefined ? { attenLimitDb: o.attenLimitDb } : {}),
    }
    worker.postMessage(init)
    await streamPcm({
      ffmpeg: o.ffmpeg,
      file: o.file,
      sampleRate: SR,
      ...(o.channels ? { channels: o.channels } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.onTime ? { onTime: o.onTime } : {}),
      onSamples: (data) => {
        sent += data.length
        const msg: DenoiseWorkerIn = { type: 'samples', data }
        worker.postMessage(msg, [data.buffer])
        if (sent - written < MAX_AHEAD) return undefined
        return Promise.race([new Promise<void>((r) => (resume = r)), processed])
      },
    })
    const end: DenoiseWorkerIn = { type: 'end' }
    worker.postMessage(end)
    await processed
    if (o.signal?.aborted) throw new CancelledError()
    out.end()
    await saved
    return written
  } catch (err) {
    out.destroy()
    await saved.catch(() => undefined)
    if (o.signal?.aborted) throw new CancelledError()
    throw err
  } finally {
    o.signal?.removeEventListener('abort', onAbort)
    await worker.terminate()
  }
}

export interface CleanVoiceResult {
  model: string
  cached: boolean
  /** Seconds of audio and processing speed (audio seconds per wall second). */
  seconds: number
  speed: number
}

const setCleanVoice = (ctx: JobContext, id: string, v: AssetCleanVoice | undefined): void => {
  cacheOnAsset(ctx, id, { cleanVoice: v } as Partial<Asset>)
}

const activeRenders = new Map<string, Promise<CleanVoiceResult>>()

const renderCleanVoice = async (
  ctx: JobContext,
  opts: ReturnType<typeof DenoisePayloadSchema.parse>,
): Promise<CleanVoiceResult> => {
  const { asset, file } = resolveAsset(ctx, opts.assetId)
  if (asset.kind === 'image' || !asset.hasAudio) throw new Error('this media has no audio')
  const model = findDfnModel(ctx.paths)
  if (!model) throw new Error('the Clean voice model is not installed — run `pnpm bootstrap`')
  const out = cleanVoiceFile(ctx.paths, asset.id)
  const prev = asset.cleanVoice
  if (
    !opts.force &&
    prev?.status === 'ready' &&
    prev.model === CLEAN_VOICE_MODEL &&
    prev.attenLimitDb === opts.attenLimitDb &&
    existsSync(out)
  ) {
    ctx.progress(1, 'Voice already cleaned')
    return { model: CLEAN_VOICE_MODEL, cached: true, seconds: 0, speed: 0 }
  }
  const total = asset.duration ?? 0
  setCleanVoice(ctx, asset.id, {
    status: 'processing',
    model: CLEAN_VOICE_MODEL,
    version: prev?.version ?? 0,
  })
  const raw = `${out}.part.f32`
  const tmp = `${out}.part.flac`
  const t0 = performance.now()
  ctx.progress(0, 'Cleaning voice')
  try {
    const channels = await readMediaInfo(ctx.paths, asset.id).then(
      (i) => i.audioChannels,
      () => undefined,
    )
    const samples = await enhanceToRaw({
      ffmpeg: ctx.tools.ffmpeg,
      file,
      model,
      output: raw,
      ...(opts.attenLimitDb !== undefined ? { attenLimitDb: opts.attenLimitDb } : {}),
      ...(channels ? { channels } : {}),
      signal: ctx.signal,
      onTime: (t) => {
        if (total > 0) ctx.progress(Math.min(0.95, (0.95 * t) / total), 'Cleaning voice')
      },
    })
    await runChecked(
      'ffmpeg (clean voice encode)',
      ctx.tools.ffmpeg,
      [
        ...FF_BASE,
        '-f',
        'f32le',
        '-ar',
        String(SR),
        '-ac',
        '1',
        '-i',
        raw,
        '-c:a',
        'flac',
        '-sample_fmt',
        's32',
        '-y',
        tmp,
      ],
      { signal: ctx.signal },
    )
    await rename(tmp, out)
    setCleanVoice(ctx, asset.id, {
      status: 'ready',
      model: CLEAN_VOICE_MODEL,
      ...(opts.attenLimitDb !== undefined ? { attenLimitDb: opts.attenLimitDb } : {}),
      version: (prev?.version ?? 0) + 1,
    })
    const seconds = samples / SR
    const speed = seconds / Math.max(1e-3, (performance.now() - t0) / 1000)
    ctx.progress(1, `Voice cleaned (${speed.toFixed(1)}× realtime)`)
    return { model: CLEAN_VOICE_MODEL, cached: false, seconds, speed }
  } catch (err) {
    await rm(tmp, { force: true })
    const keep = prev?.status === 'ready' && existsSync(out) ? prev : undefined
    setCleanVoice(
      ctx,
      asset.id,
      keep ??
        (ctx.signal.aborted
          ? undefined
          : { status: 'failed', model: CLEAN_VOICE_MODEL, version: prev?.version ?? 0 }),
    )
    throw err
  } finally {
    await rm(raw, { force: true })
  }
}

export const denoiseJob: JobDefinition = {
  kind: 'denoise',
  resource: 'cpu',
  defaultPriority: 35,
  handler: async (ctx): Promise<CleanVoiceResult> => {
    const opts = parsePayload(DenoisePayloadSchema, ctx.payload)
    const output = cleanVoiceFile(ctx.paths, opts.assetId)
    const previous = activeRenders.get(output)
    const render = (async () => {
      await previous?.catch(() => undefined)
      if (ctx.signal.aborted) throw new CancelledError()
      return renderCleanVoice(ctx, opts)
    })()
    activeRenders.set(output, render)
    try {
      return await render
    } finally {
      if (activeRenders.get(output) === render) activeRenders.delete(output)
    }
  },
}
