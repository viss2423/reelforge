import type { Asset, AutoEditPlan } from '@reelforge/core'

type Moment = AutoEditPlan['moments'][number]
export interface Frame {
  at: number
  luma?: Uint8Array
  palette: number[]
  light: number
  detail: number
  x: number
  y: number
}
export type Footage = Record<string, Frame[]>
/** Four horizontal/vertical colour regions and the centre of visible detail,
 * computed on the existing filmstrip. A frame is 12×12 pixels, never the original. */
export function describeFrame(rgba: Uint8ClampedArray, at: number): Frame {
  const palette = Array<number>(12).fill(0)
  const tile = new Uint8Array(144)
  let light = 0,
    edge = 0,
    cx = 0,
    cy = 0
  const luma = (i: number) => (rgba[i]! * 0.299 + rgba[i + 1]! * 0.587 + rgba[i + 2]! * 0.114) / 255
  for (let i = 0; i < 144; i++) {
    const x = i % 12,
      y = Math.floor(i / 12),
      p = i * 4
    const cell = 3 * ((x >= 6 ? 1 : 0) + (y >= 6 ? 2 : 0))
    for (let c = 0; c < 3; c++) palette[cell + c] = palette[cell + c]! + rgba[p + c]! / (36 * 255)
    const l = luma(p)
    tile[i] = Math.round(l * 255)
    light += l
    const delta = (x ? Math.abs(l - luma(p - 4)) : 0) + (y ? Math.abs(l - luma(p - 48)) : 0)
    edge += delta
    cx += delta * x
    cy += delta * y
  }
  return {
    at,
    luma: tile,
    palette,
    light: light / 144,
    detail: Math.min(1, edge / 28),
    x: edge ? cx / (11 * edge) : 0.5,
    y: edge ? cy / (11 * edge) : 0.5,
  }
}

function distance(a: Frame, b: Frame) {
  const colour = a.palette.reduce((sum, v, i) => sum + Math.abs(v - b.palette[i]!), 0) / 12
  return colour + 0.35 * Math.hypot(a.x - b.x, a.y - b.y) + 0.12 * Math.abs(a.detail - b.detail)
}

/** Multiple windows of one take can look almost identical. Require three
 * genuinely different views and enough coverage to compare the chosen cuts. */
export function distinctViews(moments: readonly Moment[], frames: Footage) {
  const views: Frame[] = []
  let covered = 0
  for (const m of moments) {
    const frame = frames[m.assetId]?.find((f) => f.at >= m.start && f.at < m.end)
    if (!frame || frame.light < 0.05 || frame.light > 0.95) continue
    covered++
    if (views.length < 3 && views.every((v) => distance(frame, v) >= 0.08)) views.push(frame)
  }
  return views.length === 3 && covered >= moments.length * 0.65
}

interface Drift {
  x: number
  y: number
  speed: number
}

/** Estimate screen direction only. Filmstrips are too sparse to retime a cut.
 * Match the same central 8×8 patch at every offset, discounting a small change
 * in exposure. A flat wall, repeated pattern or a scene cut gets no vote. */
export function drift(a: Frame, b: Frame): Drift | undefined {
  const dt = b.at - a.at
  if (!a.luma || !b.luma || dt <= 0 || dt > 1_000_000) return undefined
  const exposure = (b.light - a.light) * 255
  if (Math.abs(exposure) > 40) return undefined
  let texture = 0
  for (let row = 2; row < 10; row++) {
    for (let i = row * 12 + 2; i < row * 12 + 10; i++) {
      texture += Math.abs(a.luma[i]! - a.luma[i - 1]!) + Math.abs(a.luma[i]! - a.luma[i - 12]!)
    }
  }
  if (texture < 64 * 12) return undefined
  let best = Infinity,
    next = Infinity,
    still = 0,
    x = 0,
    y = 0
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const offset = dy * 12 + dx
      let error = 0
      for (let row = 2; row < 10; row++) {
        for (let i = row * 12 + 2; i < row * 12 + 10; i++)
          error += Math.abs(b.luma[i + offset]! - a.luma[i]! - exposure)
      }
      error /= 64
      if (!offset) still = error
      if (error < best) {
        next = best
        best = error
        x = dx
        y = dy
      } else next = Math.min(next, error)
    }
  }
  if (best > 16 || still < best * 1.6 + 8 || next < best * 1.3 + 4) return undefined
  const length = Math.hypot(x, y)
  return { x: x / length, y: y / length, speed: length / dt }
}

function view(m: Moment, frames: Footage, assets: Record<string, Asset>, motion: boolean) {
  const samples = frames[m.assetId]?.filter((f) => f.at >= m.start && f.at < m.end) ?? []
  const focus = assets[m.assetId]?.subject
  const first = samples[0],
    last = samples.at(-1)
  let movement = 0
  for (let i = 1; i < samples.length; i++)
    movement = Math.max(movement, distance(samples[i - 1]!, samples[i]!))
  const quality = first
    ? Math.min(1, first.light * 6, (1 - first.light) * 6) * (0.3 + 0.7 * first.detail)
    : 0
  const strength =
    quality +
    0.38 * (focus?.confidence ?? 0) +
    0.25 * Math.min(1, m.score ?? 0) +
    Math.min(0.35, movement)
  let entry: Drift | undefined, exit: Drift | undefined
  if (
    motion &&
    first &&
    last &&
    samples.length >= 2 &&
    !assets[m.assetId]?.scenes?.some((t) => t > m.start && t < m.end)
  ) {
    if (first.at - m.start <= 1_000_000) entry = drift(first, samples[1]!)
    if (m.end - last.at <= 1_000_000) {
      if (samples.length === 2 && first.at - m.start <= 1_000_000) exit = entry
      else exit = drift(samples.at(-2)!, last)
    }
  }
  return { m, first, last, strength, entry, exit, scale: focus ? focus.w * focus.h : 0 }
}

/** A match cut follows colour and framing, while varying shot size. Reserve a
 * related frame for the return to the opening. No source is duplicated. */
export function sequence(
  original: readonly Moment[],
  frames: Footage,
  assets: Record<string, Asset>,
  drop: boolean,
  motion = false,
) {
  const pool = original
    .map((m) => view(m, frames, assets, motion))
    .toSorted((a, b) => b.strength - a.strength)
  if (pool.length < 3) return [...original]
  const hero = pool.shift()!
  const first = drop ? pool.shift()! : hero
  const join = (a: typeof hero, b: typeof hero) => {
    // Two parts of one recording side by side look like a mistake, not a match.
    const again = a.m.assetId === b.m.assetId ? 0.3 : 0
    return again + match(a, b)
  }
  const match = (a: typeof hero, b: typeof hero) => {
    if (!a.last || !b.first) return 1
    const d = distance(a.last, b.first)
    const base = d + (d < 0.025 ? 0.4 : 0) - 0.16 * Math.abs(a.scale - b.scale)
    // Direction breaks close contests. Keep the original hook, duplicate
    // penalty and framing preferences when the shots differ substantially.
    const u = a.exit,
      v = b.entry
    if (!u || !v || d < 0.025 || d > 0.25) return base
    const speed = Math.min(u.speed, v.speed) / Math.max(u.speed, v.speed)
    return base - 0.07 * speed * (u.x * v.x + u.y * v.y)
  }
  const take = (score: (s: typeof hero) => number) => {
    let best = 0
    for (let i = 1; i < pool.length; i++) if (score(pool[i]!) < score(pool[best]!)) best = i
    return pool.splice(best, 1)[0]!
  }
  const last = take((s) => join(s, first))
  const ordered = [first]
  while (pool.length) {
    const prev = ordered.at(-1)!
    ordered.push(take((s) => join(prev, s) + join(s, last) / pool.length))
  }
  ordered.push(last)
  if (drop)
    ordered.splice(Math.min(ordered.length - 1, Math.round((original.length - 1) * 0.6)), 0, hero)
  return ordered.map(({ m }, i) => ({
    ...m,
    role:
      i === 0
        ? ('hook' as const)
        : i === ordered.length - 1
          ? ('payoff' as const)
          : ('value' as const),
  }))
}
