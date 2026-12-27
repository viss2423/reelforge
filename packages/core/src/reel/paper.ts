/**
 * Paper pieces of the photos of a reel, made on the host as pictures of their own (WebP with a
 * transparent ground): the subject cut out with a rim of paper, the photo as a torn print, and
 * the sheets they are laid on. Being ordinary pictures they look the same in the preview and in
 * the export. `reel/collage.ts` makes a reel of them.
 */
import type { Asset, AssetSubject } from '../schema.ts'
import { isSoundKit } from './soundkit.ts'

/** The papers there are, and the colour of each. */
export const PAPER_COLOURS = {
  cream: '#EFE8D9',
  kraft: '#C5A47A',
  grid: '#F4F3EE',
  black: '#1F1E1F',
  red: '#CF4A33',
  blue: '#3457A6',
  yellow: '#E9B43C',
  green: '#5C7F5F',
} as const
export type PaperSheet = keyof typeof PAPER_COLOURS
export const PAPER_SHEETS = Object.keys(PAPER_COLOURS) as PaperSheet[]

/** Another look of the paper needs another number: the files are kept by browsers for good. */
const LOOK = 1
/** Pieces made of photos. 2: in the photo's true colours. */
const PHOTO_LOOK = 2
export const tornId = (assetId: string): string => `paper-${assetId}-t${PHOTO_LOOK}`
export const cutId = (assetId: string, matte: number): string =>
  `paper-${assetId}-c${PHOTO_LOOK}-${matte}`
export const sheetId = (name: PaperSheet): string => `paper-sheet-${name}-${LOOK}`
/** A torn piece of the same paper. */
export const scrapId = (name: PaperSheet): string => `paper-scrap-${name}-${LOOK}`

/** The photo a piece with this id was made of. */
export const photoOfPiece = (id: string): string | undefined =>
  /^paper-(.+)-(?:t\d+|c\d+-\d+)$/.exec(id)?.[1]

/** Made by the app for its own edits: not something of the creator's to choose from. */
export const isMade = (a: Pick<Asset, 'id' | 'paper'>): boolean => isSoundKit(a) || !!a.paper

const MADE = '(?:hand ?-?made|paper|scrap ?-?book|cut ?-?outs?|collage|stop ?-?motion)'
const THESE = '(?:it|this|these|them|those|(?:the|my) (?:reel|video|photos|pics|pictures|clips))'
const HANDMADE_ASK = new RegExp(
  '^(?:please |now |can you |could you )*' +
    '(?:(?:make|turn|create|do|edit|give|build|try|use|cut|i want|i would like|go for)(?: me| us)?)?' +
    `(?: ?${THESE})?(?: into| look| feel| in| as| like| more)*(?: ?(?:an?|the|some))?` +
    `(?: ?(?:nice|cool|cute|fun|creative|new|little|real))* ?${MADE}` +
    `(?:[ -](?:${MADE}|style|look|edit|reel|effect|vibe|video|montage|animation))*` +
    `(?: (?:of|from|with|using|out of) (?:all )?(?:of )?${THESE})?(?: please)?$`,
)
/** One wish, in lower case: a new edit made by hand ("turn these into a scrapbook"). */
export const asksForHandmade = (wish: string): boolean => HANDMADE_ASK.test(wish.trim())

/**
 * So long an edit waits for its paper when it is asked for by name, or when nobody has to look
 * on: the first cut-outs take the host a while.
 */
export const PAPER_WAIT_MS = 40_000

/** Whether a photo shows somebody or something that can be cut out of it. */
export const canCutOut = (s: AssetSubject | undefined): boolean => {
  if (!s) return false
  const area = s.w * s.h
  return (s.source === 'face' || !!s.labels?.length) && area >= 0.06 && area <= 0.8 && s.faces <= 2
}

export interface PaperPieces {
  torn?: Asset
  cut?: Asset
}

/** A handmade reel of so many photos ends on a wall of them. */
export const WALL = 12

/** One or two without a print are shown whole between the others; more would stand out. */
export const enoughPrints = (prints: number, photos: number): boolean =>
  prints >= 3 && prints >= photos * 0.8

/** The paper pieces there are, by the photo they are of; the newest cut-out of each. */
export function papersOf(assets: Readonly<Record<string, Asset>>): Map<string, PaperPieces> {
  const out = new Map<string, PaperPieces>()
  for (const a of Object.values(assets)) {
    if (!a.paper?.of || !/^(cut|torn)$/.test(a.paper.as) || !a.width || !a.height) continue
    const has = out.get(a.paper.of) ?? {}
    if (a.paper.as === 'torn') has.torn = a
    else if (!has.cut || has.cut.createdAt < a.createdAt) has.cut = a
    out.set(a.paper.of, has)
  }
  return out
}

export const sheetsOf = (assets: Readonly<Record<string, Asset>>): PaperSheet[] =>
  PAPER_SHEETS.filter((n) => assets[sheetId(n)] && assets[scrapId(n)])
