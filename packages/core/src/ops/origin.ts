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
import type { Clip, MediaClip, Origin, TextClip } from '../schema.ts'
import { hashSeed } from './seed.ts'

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

const print = (of: unknown): string =>
  hashSeed(
    JSON.stringify(of, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => (a < b ? -1 : 1)))
        : v,
    ),
  ).toString(36)

/** The clip as it is now, its id and origin aside: any change by anyone gives another print. */
const printOf = (c: TextClip): string => {
  const { id: _, origin: __, ...rest } = c
  return print(rest)
}

/** How a text is set, whatever it says and whenever it is there. */
const lookOf = ({ style, transform }: TextClip): string => print({ style, transform })

/** Notes the look a generated text was given. */
export const signLook = (c: TextClip): void => {
  if (c.origin) c.origin = { ...c.origin, look: lookOf(c) }
}

/** True when somebody changed the look a text was generated with: that look is theirs. */
export const isRestyled = (c: TextClip): boolean =>
  c.origin?.look !== undefined && c.origin.look !== lookOf(c)

/** `c` takes the place of `old`, look and all: still theirs if it was, else as generated. */
export const inheritLook = (c: TextClip, old: TextClip): void => {
  if (!c.origin || old.origin?.look === undefined) return
  c.origin = { ...c.origin, look: isRestyled(old) ? 'theirs' : lookOf(c) }
}

/** Another origin for the same text: whether its look is theirs stays known. */
export const reoriginate = (c: TextClip, by: Origin['by']): void => {
  const look = c.origin?.look
  c.origin = { ...origin(by), ...(look !== undefined ? { look } : {}) }
}

/** Marks a text as the template's, as it stands. */
export const signTemplateText = (c: TextClip): void => {
  c.origin = origin('template', printOf(c))
}

/**
 * True for a text a template put on the reel and nobody has changed since: the next template
 * may replace it. Reworded, restyled, moved or copied, it is the creator's.
 */
export const isUntouchedTemplateText = (c: Clip): boolean =>
  c.type === 'text' && c.origin?.by === 'template' && c.origin.run === printOf(c)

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
