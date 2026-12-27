/** Makes the pieces a reel shows once more when they are gone: from the same photo they look the same. */
import { photoOfPiece, scrapId, sheetId, PAPER_SHEETS } from '@reelforge/core'
import { known, piecesOf, sheets, type PaperDeps } from './index.ts'

/** Those that cannot be made stay away: whoever needs them says so. */
export const makeAgain = async (d: PaperDeps, ids: Iterable<string>): Promise<void> => {
  const gone = new Set([...ids].filter((id) => id.startsWith('paper-') && !known(d, id)))
  const papers = PAPER_SHEETS.filter((name) => gone.has(sheetId(name)) || gone.has(scrapId(name)))
  const photos = new Set([...gone].flatMap((id) => photoOfPiece(id) ?? []))
  await Promise.allSettled([
    sheets(d, papers),
    ...[...photos].map(async (id) => {
      const photo = d.store.getAsset(id)
      if (photo) await piecesOf(d, photo)
    }),
  ])
}
