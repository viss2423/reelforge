/**
 * Provenance of generated elements: what an Auto edit run or a chat / Ask request put on
 * the reel carries an `origin`, so the next run of the same kind can find it and replace
 * it (one hook, one music bed, one motion per photo) instead of stacking a second layer on
 * top. Anything without an origin was placed by hand and is left to the creator.
 *
 * Projects from before origins existed: Auto edit's texts were named "Auto edit · …", so
 * `originOf` still recognises them (no rewrite of stored projects is needed).
 */
import { newId } from '../ids.ts'
import type { Clip, MediaClip, Origin } from '../schema.ts'

/** Name prefix of the texts Auto edit placed (before origins, the only mark they had). */
export const AUTO_TEXT_PREFIX = 'Auto edit'

/** A fresh run id (one Auto edit, one chat turn). */
export const newRun = (): string => newId('g_')

/** The origin of a generated element. */
export const origin = (by: Origin['by'], run?: string): Origin => ({
  by,
  ...(run !== undefined ? { run } : {}),
})

/** Who generated `c` (undefined: placed by hand). */
export const originOf = (c: Clip): Origin['by'] | undefined =>
  c.origin?.by ??
  (c.type === 'text' && c.name?.startsWith(AUTO_TEXT_PREFIX) ? 'autoedit' : undefined)

/** True when `c` was generated (by `by`, when given). */
export const isGenerated = (c: Clip, by?: Origin['by']): boolean => {
  const o = originOf(c)
  return o !== undefined && (by === undefined || o === by)
}

/** True when the clip's motion (keyframes / autoMotion / auto zoom) was generated. */
export const hasGeneratedMotion = (c: MediaClip): boolean => !!c.motionOrigin || !!c.autoZoom

/** True when the clip moves by itself: position / scale keyframes or a photo's auto motion. */
export const isMoving = (c: MediaClip): boolean => {
  const t = c.transform
  return (
    (c.type === 'image' && c.autoMotion !== 'none') ||
    [t.x, t.y, t.scale].some((a) => a.keyframes.length > 0)
  )
}

/**
 * Stops the clip moving: position and scale keyframes go (each held at the value its
 * motion started from), a photo's auto motion and the auto-zoom flag too. Rotation and
 * opacity animations stay. Returns true when the clip was moving.
 */
export const freezeMotion = (c: MediaClip): boolean => {
  const moving = isMoving(c) || !!c.autoZoom
  const t = c.transform
  for (const a of [t.x, t.y, t.scale]) {
    if (a.keyframes.length) a.value = a.keyframes[0]!.value
    a.keyframes = []
  }
  if (c.type === 'image') c.autoMotion = 'none'
  delete c.autoZoom
  delete c.motionOrigin
  return moving
}
