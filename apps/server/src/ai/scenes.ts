/**
 * `scenes` job: shot-cut detection with TransNetV2 (shots/transnet.ts) when installed, else
 * FFmpeg `scdet` on a 320 px downscale (hardware decode when available). Cut times are the
 * first frame of each new shot, in source us.
 */
import { existsSync } from 'node:fs'
import type { Asset } from '@reelforge/core'
import type { JobContext, JobDefinition } from '../contracts.ts'
import { analysisHwaccelArgs, withHwDecodeFallback } from '../media/hwdecode.ts'
import { assetFile } from '../paths.ts'
import { detectShots, findShotModel } from './shots/transnet.ts'
import { cacheOnAsset, FF_PROGRESS, parseProgressLine, resolveAsset } from './media.ts'
import { parsePayload, ScenesPayloadSchema } from './payloads.ts'
import { runChecked } from './proc.ts'

/** Cuts closer than this to the previous one are flashes/strobes, not new shots. */
export const MIN_SHOT_US = 250_000

/** `[Parsed_scdet_1 @ …] lavfi.scd.score: 22.564, lavfi.scd.time: 2.002` → us */
export const parseScdetLine = (line: string): number | undefined => {
  const m = /lavfi\.scd\.time:\s*(-?[\d.]+)/.exec(line)
  if (!m) return undefined
  const t = Number(m[1])
  return Number.isFinite(t) && t > 0 ? Math.round(t * 1_000_000) : undefined
}

/** Sort, de-duplicate and drop cuts within `minShot` of the previous kept cut. */
export const cleanCuts = (cuts: readonly number[], minShot = MIN_SHOT_US): number[] => {
  const out: number[] = []
  for (const t of cuts.toSorted((a, b) => a - b)) {
    const last = out.at(-1)
    if (t >= minShot && (last === undefined || t - last >= minShot)) out.push(t)
  }
  return out
}

export interface SceneOptions {
  ffmpeg: string
  file: string
  /** scdet threshold in percent (default 10). */
  threshold?: number
  signal?: AbortSignal
  onTime?: (us: number) => void
  onBlackRanges?: (ranges: NonNullable<Asset['blackRanges']>) => void
}

/** Detect shot cuts in a video file. */
export const detectScenes = async (o: SceneOptions): Promise<number[]> => {
  let cuts: number[] = []
  const gaps: NonNullable<Asset['blackRanges']> = []
  const detectBlack = o.onBlackRanges ? 'blackdetect=d=0.18:pix_th=0.10,' : ''
  const hw = await analysisHwaccelArgs(o.ffmpeg)
  // A hardware-decode device failure retries once in software (see media/hwdecode.ts).
  await withHwDecodeFallback(hw, (hwArgs) => {
    gaps.length = 0
    cuts = []
    return runChecked(
      'ffmpeg scdet',
      o.ffmpeg,
      [
        '-hide_banner',
        '-nostdin',
        '-nostats',
        // scdet reports through the log at info level; everything else stays quiet enough.
        '-loglevel',
        'info',
        ...FF_PROGRESS,
        ...hwArgs,
        '-i',
        o.file,
        '-map',
        '0:v:0',
        '-an',
        '-sn',
        '-dn',
        '-vf',
        `scale=320:-2:flags=fast_bilinear,${detectBlack}scdet=threshold=${o.threshold ?? 10}`,
        '-f',
        'null',
        '-',
      ],
      {
        ...(o.signal ? { signal: o.signal } : {}),
        onStderrLine: (line) => {
          if (o.onBlackRanges && line.includes('black_start:')) {
            const gap = /black_start:([\d.]+)\s+black_end:([\d.]+)/.exec(line)
            if (gap) {
              const start = Math.round(Number(gap[1]) * 1e6)
              const end = Math.round(Number(gap[2]) * 1e6)
              if (end > start) gaps.push({ start, end })
            }
          }
          const cut = parseScdetLine(line)
          if (cut !== undefined) {
            cuts.push(cut)
            return
          }
          const t = parseProgressLine(line)
          if (t !== undefined) o.onTime?.(t)
        },
      },
    )
  })
  o.onBlackRanges?.(gaps)
  return cleanCuts(cuts)
}

export type SceneEngine = 'transnet' | 'scdet'

export interface ScenesResult {
  scenes: number[]
  engine: SceneEngine
  /** Why TransNetV2 was not used although installed (it failed and scdet took over). */
  fallback?: string
}

/** The editing proxy when it is ready (640 px decodes far faster), else the original. */
const analysisFile = (ctx: JobContext, asset: Asset, original: string): string => {
  const proxy = assetFile(ctx.paths, asset, 'proxy')
  return asset.proxy === 'ready' && existsSync(proxy) ? proxy : original
}

/** Auto edit may finish on clear hard cuts. Sparse cuts or flashes need the model. */
export function clearMontage(cuts: readonly number[], duration: number) {
  if (cuts.length < 2 || duration <= 0) return false
  let previous = 0
  for (const t of [...cuts, duration]) {
    const gap = t - previous
    // Close flashes and long scenes with possible dissolves need the network.
    if (gap < 600_000 || gap > 10_000_000) return false
    previous = t
  }
  return true
}

/**
 * Shot cuts of a video asset: TransNetV2 (finds dissolves and fades, ignores flashes and fast
 * pans; see shots/transnet.ts) when the model is installed, FFmpeg `scdet` otherwise or when
 * the network fails. Cached on the asset, so Auto edit, highlights, reframe and "Split at
 * scenes" all cut on the same shot boundaries.
 */
export const scenesJob: JobDefinition = {
  kind: 'scenes',
  resource: 'cpu',
  // Before the thumbnails, like beats: an edit waits for it.
  defaultPriority: 12,
  handler: async (ctx): Promise<ScenesResult> => {
    const opts = parsePayload(ScenesPayloadSchema, ctx.payload)
    const { asset, file } = resolveAsset(ctx, opts.assetId)
    if (asset.kind !== 'video') throw new Error('scene detection needs a video asset')
    const total = asset.duration ?? 0
    const onTime = (t: number): void => {
      if (total > 0) ctx.progress(Math.min(0.99, t / total), 'Detecting scenes')
    }
    const useScdet =
      opts.engine === 'scdet' || (opts.engine !== 'transnet' && opts.threshold !== undefined)
    const model = useScdet ? undefined : findShotModel(ctx.paths)
    if (opts.engine === 'transnet' && !model) {
      throw new Error('the shot-detection model is not installed — run `pnpm bootstrap`')
    }
    ctx.progress(0, 'Detecting scenes')
    let result: ScenesResult | undefined
    let fallback: string | undefined
    let scan: number[] | undefined
    let blackRanges: Asset['blackRanges']
    const collect = opts.quick
      ? {
          onBlackRanges: (ranges: NonNullable<Asset['blackRanges']>) => {
            // Keep a frame of clearance for timebase conversion during retiming.
            const frame = Math.ceil(1e6 / (asset.fps || 24))
            blackRanges = ranges
              .map(({ start, end }) => ({
                start: Math.max(0, start - frame),
                end: Math.min(total || Infinity, end + frame),
              }))
              .filter((g) => g.end > g.start)
          },
        }
      : {}
    if (model && opts.quick && opts.engine !== 'transnet') {
      try {
        scan = await detectScenes({
          ...collect,
          ffmpeg: ctx.tools.ffmpeg,
          file: analysisFile(ctx, asset, file),
          signal: ctx.signal,
        })
        if (clearMontage(scan, total)) result = { scenes: scan, engine: 'scdet' }
      } catch (err) {
        if (ctx.signal.aborted) throw err
        ctx.log.warn({ err }, 'Fast scene scan unavailable, using TransNetV2')
      }
    }
    if (model && !result) {
      try {
        const r = await detectShots({
          ffmpeg: ctx.tools.ffmpeg,
          file: analysisFile(ctx, asset, file),
          model,
          ...(asset.fps ? { fps: asset.fps } : {}),
          ...(total > 0 ? { seconds: total / 1e6 } : {}),
          ...(opts.provider && opts.provider !== 'auto' ? { provider: opts.provider } : {}),
          signal: ctx.signal,
          onTime,
        })
        result = { scenes: cleanCuts(r.cuts), engine: 'transnet' }
      } catch (err) {
        if (ctx.signal.aborted || opts.engine === 'transnet') throw err
        fallback = err instanceof Error ? err.message : String(err)
        ctx.log.warn({ err: fallback }, 'TransNetV2 failed; falling back to scdet')
      }
    }
    result ??= {
      scenes:
        scan ??
        (await detectScenes({
          ...collect,
          ffmpeg: ctx.tools.ffmpeg,
          file: analysisFile(ctx, asset, file),
          signal: ctx.signal,
          ...(opts.threshold !== undefined ? { threshold: opts.threshold } : {}),
          onTime,
        })),
      engine: 'scdet',
      ...(fallback ? { fallback } : {}),
    }
    if (blackRanges?.length) {
      // Include the edges as stops for beat alignment. A model cut inside
      // a fade must not displace the first black frame.
      const edges = blackRanges
        .flatMap((g) => [g.start, g.end])
        .filter((t) => t > 0 && (!total || t < total))
      const gaps = blackRanges
      let i = 0
      const visibleCuts = result.scenes.filter((t) => {
        while (i < gaps.length && gaps[i]!.end + MIN_SHOT_US <= t) i++
        return !gaps[i] || t <= gaps[i]!.start - MIN_SHOT_US
      })
      result.scenes = [...new Set([...visibleCuts, ...edges])].toSorted((a, b) => a - b)
    }
    cacheOnAsset(ctx, asset.id, { scenes: result.scenes, ...(blackRanges ? { blackRanges } : {}) })
    ctx.progress(1, `${result.scenes.length} cuts`)
    return result
  },
}
