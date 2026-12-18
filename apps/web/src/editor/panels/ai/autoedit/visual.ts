import type { Asset, AutoEditPlan } from '@reelforge/core'

type Moment = AutoEditPlan['moments'][number]
export interface Frame {
  at: number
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
    light += l
    const delta = (x ? Math.abs(l - luma(p - 4)) : 0) + (y ? Math.abs(l - luma(p - 48)) : 0)
    edge += delta
    cx += delta * x
    cy += delta * y
  }
  return {
    at,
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

function view(m: Moment, frames: Footage, assets: Record<string, Asset>) {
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
  return { m, first, last, strength, scale: focus ? focus.w * focus.h : 0 }
}

/** A match cut follows colour and framing, while varying shot size. Reserve a
 * related frame for the return to the opening. No source is duplicated. */
export function sequence(
  original: readonly Moment[],
  frames: Footage,
  assets: Record<string, Asset>,
  drop: boolean,
) {
  const pool = original
    .map((m) => view(m, frames, assets))
    .toSorted((a, b) => b.strength - a.strength)
  if (pool.length < 3) return [...original]
  const hero = pool.shift()!
  const first = drop ? pool.shift()! : hero
  const join = (a: typeof hero, b: typeof hero) => {
    if (!a.last || !b.first) return 1
    const d = distance(a.last, b.first)
    return d + (d < 0.025 ? 0.4 : 0) - 0.16 * Math.abs(a.scale - b.scale)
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
