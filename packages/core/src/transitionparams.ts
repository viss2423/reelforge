/**
 * Curves of the transitions that are more than a plain FFmpeg `xfade`, shared by the browser
 * preview and the FFmpeg compiler. `p` is forward progress 0..1; where a transition cuts, it
 * shows the outgoing clip while p < 0.5 and the incoming clip from then on.
 */

/** Cubic ease in and out. */
export const easeInOutCubic = (p: number): number =>
  p < 0.5 ? 4 * p * p * p : 1 - (2 - 2 * p) ** 3 / 2

/** 0 at both ends, 1 at the cut, with most of the movement close to it. */
export const cutEase = (p: number): number => (p < 0.5 ? 2 * p : 2 - 2 * p) ** 3

/** flash: exposure at the cut. Bright, but the picture stays visible (never a white frame). */
export const FLASH_CUT = { gain: 0.6, lift: 0.05 } as const
export const flashCutLevel = (p: number): number => (1 - Math.abs(2 * p - 1)) ** 2

/** fadewhite: most white mixed over the crossfade. */
export const WHITE_DIP = 0.6
export const whiteDip = (p: number): number => WHITE_DIP * Math.sin(Math.PI * p) ** 2

/** zoomin: the outgoing clip pushes in, the incoming one settles from a smaller zoom. */
export const ZOOM_CUT = { out: 0.5, in: 0.25 } as const
export const zoomCut = (p: number): number =>
  1 + (p < 0.5 ? ZOOM_CUT.out : ZOOM_CUT.in) * cutEase(p)

/** spin: turn at the cut (radians). The incoming clip continues the same turn. */
export const SPIN_ANGLE = 0.45
/** Turn and the zoom that keeps the corners of a `w`×`h` frame covered. */
export function spinCut(p: number, w: number, h: number): { theta: number; zoom: number } {
  const theta = SPIN_ANGLE * cutEase(p) * (p < 0.5 ? 1 : -1)
  return {
    theta,
    zoom: Math.cos(theta) + (Math.max(w, h) / Math.min(w, h)) * Math.abs(Math.sin(theta)),
  }
}

/** whip: sideways blur (sigma as a fraction of the width) of the eased slide. */
export const WHIP_BLUR = 0.045
export const whipBlur = (p: number): number => WHIP_BLUR * Math.sin(Math.PI * p) ** 2

/** glitch: horizontal bands (top and height as fractions of the frame)… */
export const GLITCH_BANDS: readonly (readonly [top: number, height: number])[] = [
  [0.06, 0.05],
  [0.22, 0.1],
  [0.41, 0.035],
  [0.55, 0.13],
  [0.8, 0.06],
]
/** …pushed sideways by these fractions of the width, held for one step each… */
export const GLITCH_SHIFTS: readonly (readonly number[])[] = [
  [0, 0.03, 0, 0, -0.02],
  [-0.05, 0, 0.08, -0.04, 0],
  [0.06, -0.1, 0, 0.07, 0.09],
  [0, 0.08, -0.09, -0.07, 0.05],
  [0.04, 0, 0.05, -0.03, 0],
  [0, -0.02, 0, 0.015, 0],
]
/** …with a colour fringe (fraction of the width) per step. */
export const GLITCH_FRINGE: readonly number[] = [0.004, 0.01, 0.018, 0.016, 0.008, 0.003]
export const glitchStep = (p: number): number =>
  Math.max(0, Math.min(GLITCH_SHIFTS.length - 1, Math.floor(p * GLITCH_SHIFTS.length + 1e-6)))
/** Band edges and shifts are whole even pixels: 4:2:0 video cannot move by less. */
export const evenPx = (v: number): number => Math.round(v / 2) * 2
