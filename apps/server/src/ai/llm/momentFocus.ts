/**
 * Where the subject is in each chosen moment of a video, so a landscape recording is framed
 * on it in 9:16 instead of being cut down the middle. One proxy frame per moment through the
 * object detector auto-reframe installs, at half its size: enough for a person, an animal or
 * a vehicle, several times cheaper than a reframe pass. Bounded in time, and optional.
 */
import { existsSync } from 'node:fs'
import type { Asset, Us } from '@reelforge/core'
import type { JobContext } from '../../contracts.ts'
import { assetFile } from '../../paths.ts'
import { detectThings, objectModel } from '../labels.ts'
import { PERSON, SALIENT_CLASSES, type Detection } from '../reframe/objects.ts'
import { decodeFrame } from '../subject.ts'

export interface MomentFocus {
  /** Centre, 0..1 of the frame. */
  x: number
  y: number
  box: { x: number; y: number; w: number; h: number }
}

export type Locator = (
  assetId: string,
  at: Us,
  signal: AbortSignal,
) => Promise<MomentFocus | undefined>

interface Located {
  assetId: string
  start: Us
  end: Us
  focus?: MomentFocus
}

const SIZE = 320
const MIN_SCORE = 0.45
/** Smaller than this share of the frame is a passer-by or a speck. */
const MIN_AREA = 0.003
/** Share of a 16:9 frame's width that a 9:16 crop shows. */
const CROP = 0.316
/** The most the whole pass may add to an edit (16 frames took 2.6 s with the model loaded). */
const BUDGET_MS = 4_000
const MAX_FRAMES = 16

const r3 = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000

/** The person, animal or vehicle a frame is about, with its neighbours when they fit. Pure. */
export const focusOf = (
  dets: readonly Detection[],
  width: number,
  height: number,
): MomentFocus | undefined => {
  const things = dets
    .filter((d) => d.label === PERSON || SALIENT_CLASSES.has(d.label))
    .map((d) => ({
      label: d.label,
      x: d.x / width,
      y: d.y / height,
      w: d.w / width,
      h: d.h / height,
      weight: ((d.w * d.h) / (width * height)) * d.score * (d.label === PERSON ? 1.5 : 1),
    }))
    .filter((d) => d.w * d.h >= MIN_AREA)
    .toSorted((a, b) => b.weight - a.weight)
  const main = things[0]
  if (!main) return undefined
  let { x, y } = main
  let right = main.x + main.w
  let bottom = main.y + main.h
  for (const d of things.slice(1)) {
    if (d.label !== main.label || d.weight < main.weight * 0.5) continue
    const l = Math.min(x, d.x)
    const r = Math.max(right, d.x + d.w)
    if (r - l > CROP) continue
    x = l
    right = r
    y = Math.min(y, d.y)
    bottom = Math.max(bottom, d.y + d.h)
  }
  const box = { x: r3(x), y: r3(y), w: r3(right - x), h: r3(bottom - y) }
  return { x: r3((x + right) / 2), y: r3((y + bottom) / 2), box }
}

/** Fills in `focus` for the moments, first come first served, until the budget is spent. */
export const locateSubjects = async (
  moments: readonly Located[],
  locate: Locator,
  signal?: AbortSignal,
  budgetMs = BUDGET_MS,
): Promise<void> => {
  const groups = new Map<string, Located[]>()
  for (const m of moments) {
    const key = `${m.assetId}:${m.start}`
    const group = groups.get(key)
    if (group) group.push(m)
    else groups.set(key, [m])
  }
  const limit = AbortSignal.timeout(budgetMs)
  const stop = signal ? AbortSignal.any([signal, limit]) : limit
  const queue = [...groups.values()].slice(0, MAX_FRAMES).values()
  // Frames decode ahead of the detector, which looks at one at a time.
  const worker = async (): Promise<void> => {
    for (const group of queue) {
      if (stop.aborted) return
      const m = group[0]!
      // Early in the moment: a cut rarely shows all of it.
      const at = m.start + Math.min(700_000, Math.round((m.end - m.start) / 2))
      // oxlint-disable-next-line no-await-in-loop
      const focus = await locate(m.assetId, at, stop).catch(() => undefined)
      if (focus && !stop.aborted) for (const x of group) x.focus = focus
    }
  }
  // A detection already running finishes on its own; the edit does not wait for it.
  const over = new Promise<void>((resolve) => {
    if (stop.aborted) resolve()
    else stop.addEventListener('abort', () => resolve(), { once: true })
  })
  await Promise.race([Promise.all([worker(), worker(), worker(), worker()]), over])
  signal?.throwIfAborted()
}

const recent = new Map<string, MomentFocus | null>()
const MAX_RECENT = 512

const upright = (a: Asset): boolean => !a.width || !a.height || a.width / a.height < 0.7

/**
 * The detector-backed locator, when its model is installed and there is wide footage to
 * frame. The model loads while the footage is being ranked.
 */
export const subjectLocator = (
  ctx: JobContext,
  assetIds: readonly string[],
): { locate?: Locator } => {
  const model = objectModel(ctx.paths)
  const wide = assetIds.some((id) => {
    const a = ctx.store.getAsset(id)
    return a?.kind === 'video' && !upright(a)
  })
  if (!model || !wide) return {}
  const blank = { data: Buffer.alloc(12), width: 2, height: 2, index: 0 }
  detectThings(model, blank, SIZE).catch(() => undefined)
  return {
    locate: async (assetId, at, signal) => {
      const key = `${assetId}:${at}`
      const known = recent.get(key)
      if (known !== undefined) return known ?? undefined
      const asset = ctx.store.getAsset(assetId)
      // An upright recording already fills the canvas.
      if (asset?.kind !== 'video' || upright(asset)) return undefined
      const proxy = assetFile(ctx.paths, asset, 'proxy')
      const file = existsSync(proxy) ? proxy : assetFile(ctx.paths, asset, 'original')
      const frame = await decodeFrame(ctx.tools.ffmpeg, file, { seek: at / 1_000_000, signal })
      if (signal.aborted) return undefined
      const dets = await detectThings(model, frame, SIZE, MIN_SCORE)
      const focus = focusOf(dets, frame.width, frame.height)
      recent.set(key, focus ?? null)
      if (recent.size > MAX_RECENT) recent.delete(recent.keys().next().value!)
      return focus
    },
  }
}
