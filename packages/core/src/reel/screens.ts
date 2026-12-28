import type { Asset } from '../schema.ts'

/** A screenshot needs both edges for its text. A screen in the background
 * of an ordinary photo is not enough to change the framing. */
export const isScreenshot = (a: Asset | undefined): boolean =>
  a?.kind === 'image' && a.read?.seen === true && a.read.subjects[0] === 'screen'
