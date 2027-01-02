/** Decoding a still: used on the page and in the worker, so nothing here needs a page. */

/** Longest side kept for stills: the canvas is 1080×1920, autoMotion zooms ≤ 1.15×. */
export const MAX_IMAGE_SIDE = 2304

export type Size = { width: number; height: number }

/** Size (w, h) that fits `MAX_IMAGE_SIDE` preserving aspect, or null when no resize needed. */
export function fitImageSize(w: number, h: number, max = MAX_IMAGE_SIDE): [number, number] | null {
  const long = Math.max(w, h)
  if (long <= max || long <= 0) return null
  const k = max / long
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
}

/**
 * Shrinks while decoding when the size is known: browsers do that beside the page, and shrinking
 * a bitmap afterwards stops the picture for as long as it takes (100 ms for 12 MP).
 */
export async function decodeBitmap(blob: Blob, max: number, known?: Size): Promise<ImageBitmap> {
  const opts: ImageBitmapOptions = {
    imageOrientation: 'from-image',
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  }
  const fit = known && fitImageSize(known.width, known.height, max)
  const full = await createImageBitmap(
    blob,
    // The width alone: a photo is never pulled out of shape by a size that was wrong.
    fit ? { ...opts, resizeWidth: fit[0], resizeQuality: 'high' } : opts,
  )
  const size = fitImageSize(full.width, full.height, max)
  if (!size) return full
  const small = await createImageBitmap(full, {
    ...opts,
    resizeWidth: size[0],
    resizeHeight: size[1],
    resizeQuality: 'high',
  })
  full.close()
  return small
}
