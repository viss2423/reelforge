/**
 * Which matting model a clip needs. MODNet only knows people: on a pet or an object it keeps
 * pieces of the sofa and cuts holes in the subject. BiRefNet handles any subject but costs
 * several times more per frame, so videos use it only where the two disagree on a few
 * sample frames.
 */

/** Mean overlap from which the fast model is as good as the general one. */
export const AGREE_IOU = 0.9
/** Frames compared per video. */
export const SAMPLE_FRAMES = 3

/** Overlap (intersection over union) of two alpha planes cut at 0.5; two empty planes agree. */
export const alphaIou = (a: Float32Array, b: Float32Array): number => {
  let inter = 0
  let union = 0
  for (let i = 0; i < a.length; i++) {
    const x = (a[i] ?? 0) >= 0.5
    const y = (b[i] ?? 0) >= 0.5
    if (x && y) inter++
    if (x || y) union++
  }
  return union === 0 ? 1 : inter / union
}

/** True when the fast people-only model sees the same subject on every sample, on average. */
export const fastModelAgrees = (ious: readonly number[]): boolean =>
  ious.length > 0 && ious.reduce((s, v) => s + v, 0) / ious.length >= AGREE_IOU
