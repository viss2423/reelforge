/**
 * A reel made by hand: the photos as torn prints and cut-outs (reel/paper.ts), laid on sheets of
 * paper. A piece comes down in one go and drifts on a little: held steps, as in stop motion, look
 * like a video that stutters. Four pages take turns,
 *
 *   stand   the print, and on a beat whoever is in it stands up out of it, larger
 *   spill   the photo itself fills the frame, with cut-outs stuck over its edges
 *   spread  the print large, over what is left of the ones before it
 *
 * and `pair`, two prints on one page. In the middle of a longer one a photo has the canvas to itself,
 * and on the beat after it many cut-outs are there at once, on a paper of another colour. It ends on
 * a photo that takes the canvas. A short one ends with every piece of it on one page.
 */
import { clone } from '../ops/errors.ts'
import { hashSeed, seededRng, type Rng } from '../ops/seed.ts'
import {
  Adjustments,
  type Asset,
  type Keyframe,
  type MediaClip,
  type TextStyle,
  type Us,
} from '../schema.ts'
import {
  clamp,
  driftOf,
  H,
  key,
  landOn,
  type Pose,
  poseAt,
  r1,
  r4,
  RUNS,
  setPoses,
  W,
  wholeFrame,
} from './layers.ts'
import {
  PAPER_COLOURS,
  enoughPrints,
  papersOf,
  scrapId,
  sheetId,
  sheetsOf,
  type PaperPieces,
  type PaperSheet,
} from './paper.ts'
import { FOOD, hueGap, hueOf, LIVING, sameScene, SETTINGS, signature } from './read.ts'
import { filling, FULL, type Shot, type Stage } from './signatures.ts'
import { panelPages } from './panels.ts'

/** Where a piece lies: its middle, its width and how far it is turned, in degrees. */
interface Spot {
  x: number
  y: number
  w: number
  turn: number
}
type From = 'above' | 'left' | 'right' | 'below' | 'there'

/** How long a piece takes to its place: from above, and from outside the canvas. */
const DOWN: Us = 233_000
const ACROSS: Us = 267_000

/** A page that is up for less than this is seen and not watched. */
const BRIEF: Us = 420_000
/** The least time for a second piece to come in on the same page. */
const SECOND: Us = 620_000
/** At once on the last page; more are stamps. */
const MOST = 10

/** The size of a piece where it just fits the canvas, which is its scale 1. */
const wide = (a: Asset): number => a.width! * Math.min(W / a.width!, H / a.height!)
const tall = (a: Asset, w: number): number => (w * a.height!) / a.width!
/** As wide as asked, but no higher than `h`. */
const within = (a: Asset, w: number, h: number): number => Math.min(w, (h * a.width!) / a.height!)

/** How far (px) a piece may drift on a long page. */
const FAR = 90

/** Lays a piece down in one go, and lets it drift on a little. */
const byHand = (c: MediaClip, a: Asset, spot: Spot, by: From, rng: Rng, fps: number): void => {
  const from = c.duration < BRIEF && by !== 'there' ? 'above' : by
  const t = c.transform
  const k = spot.w / wide(a)
  const side = rng.chance(0.5) ? 1 : -1
  // Down and lying there before the next cut, however short the page is.
  const long = from === 'above' ? DOWN : ACROSS
  const land = from === 'there' ? 0 : wholeFrame(Math.min(long, c.duration * 0.55), fps)
  const off = { x: 0, y: 0 }
  if (from === 'left') off.x = -(spot.x + spot.w / 2 + 40)
  if (from === 'right') off.x = W - spot.x + spot.w / 2 + 40
  if (from === 'below') off.y = H - spot.y + tall(a, spot.w) / 2 + 40
  const [size, turn] = from === 'above' ? [1.3, 7] : [1, 9]
  // On in the direction it came in. Never aslant: a save places it on every second pixel, and
  // across and down by turns looks like a tremble.
  const on = {
    left: { x: 1, y: 0 },
    right: { x: -1, y: 0 },
    below: { x: 0, y: -1 },
    above: { x: side, y: 0 },
    there: { x: -side, y: 0 },
  }[from]
  const way = driftOf(0, c.duration - land, FAR)
  const lie = (
    p: { value: number; keyframes: Keyframe[] },
    first: number,
    there: number,
    to = 0,
    round = r1,
  ): void => {
    const keys = landOn(first, there, land, way, to, round)
    p.value = keys[0]!.value
    p.keyframes = keys.length > 1 ? keys : []
  }
  lie(t.x, r1(spot.x + off.x), r1(spot.x), on.x)
  lie(t.y, r1(spot.y + off.y), r1(spot.y), on.y)
  // Size and turn change on the way only.
  lie(t.scale, k * size, k, 0, r4)
  lie(t.rotation, r1(spot.turn + turn * side), r1(spot.turn))
}

/**
 * The papers of a reel: two it is laid on and the card torn up behind the prints. Its colour is
 * one that is in the photos; where several are, which of those is up to the seed. The papers beside
 * it are plain, or a colour next to it: never two opposites.
 */
const papersFor = (
  st: Stage,
  have: readonly PaperSheet[],
  seed: number,
): { on: PaperSheet[]; card: PaperSheet } => {
  const reads = st.shots.flatMap((s) => s.read ?? [])
  const light = reads.reduce((n, r) => n + r.brightness, 0) / (reads.length || 1)
  const hues = reads.flatMap((r) => signature(r) ?? [])
  const all = hues.reduce((k, x) => k + x.weight, 0) || 1
  /** How much of the colour in the photos is about this one. */
  const kin = (n: PaperSheet): number => {
    const h = hueOf(PAPER_COLOURS[n]).h
    return hues.reduce((k, x) => k + Math.max(0, 1 - hueGap(h, x.h) / 60) * x.weight, 0) / all
  }
  const cards = (['red', 'yellow', 'blue', 'green'] as const)
    .filter((n) => have.includes(n))
    .map((n) => ({ n, score: 0.05 + kin(n) }))
    .toSorted((a, b) => b.score - a.score)
  const fitting = cards.filter((c) => c.score >= cards[0]!.score * 0.7)
  const card = fitting[seed % (fitting.length || 1)]?.n
  // Dark for a night, else a plain one; and with it brown or the colour beside it, so that not
  // every reel lies on the same table.
  const next = cards.filter(
    (c) =>
      card &&
      c.n !== card &&
      hueGap(hueOf(PAPER_COLOURS[c.n]).h, hueOf(PAPER_COLOURS[card]).h) < 60,
  )
  const pick = seededRng(hashSeed(`${seed}|${st.shots.map((s) => s.clip.assetId).join()}|paper`))
  const base: PaperSheet[] = [
    light < 0.33 ? 'black' : pick.chance(0.5) ? 'grid' : 'cream',
    next.length && pick.chance(0.6) ? next[0]!.n : 'kraft',
  ]
  const wanted = [...base, 'kraft', 'grid', 'cream', 'black'] as PaperSheet[]
  // A title the creator has set must be readable on them.
  const clear = wanted.filter((n) => have.includes(n) && st.legible(PAPER_COLOURS[n]))
  const on = [...new Set(clear.length ? clear : wanted.filter((n) => have.includes(n)))].slice(0, 2)
  return { on, card: card ?? 'cream' }
}

/** A part of the canvas. */
interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}
const shared = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))

const boxOf = (a: Asset, s: Pick<Spot, 'x' | 'y' | 'w'>): Box => ({
  x0: s.x - s.w / 2,
  x1: s.x + s.w / 2,
  y0: s.y - tall(a, s.w) / 2,
  y1: s.y + tall(a, s.w) / 2,
})
/** The part of a photo its print shows (the server's `printCrop`). */
const printed = (a: Asset): { x: number; y: number; w: number; h: number } => {
  const [w, h] = [
    Math.min(1, (1.25 * a.height!) / a.width!),
    Math.min(1, (1.3 * a.width!) / a.height!),
  ]
  const from = (part: number, f: number): number => clamp(f - part / 2, 0, 1 - part)
  return { x: from(w, a.subject?.fx ?? 0.5), y: from(h, a.subject?.fy ?? 0.45), w, h }
}
/** The face in the box of a body: about as large as the body is wide, where it was found. */
const faceIn = (b: Box, x: number, y: number): Box => {
  const half = 0.35 * Math.min(b.x1 - b.x0, b.y1 - b.y0)
  const [cx, cy] = [clamp(x, b.x0 + half, b.x1 - half), clamp(y, b.y0 + half, b.y1 - half)]
  return { x0: cx - half, x1: cx + half, y0: cy - half, y1: cy + half }
}
/** Every order of a few things. */
const orders = <T>(all: readonly T[]): T[][] =>
  all.length < 2
    ? [[...all]]
    : all.flatMap((x, i) => orders(all.filter((_, k) => k !== i)).map((o) => [x, ...o]))

/** Smaller than this a cut-out would be blown up to be seen. */
const CUT_LEAST = 360
const COUNTED = /^(\d+) (.*)$/
const PERSON = /^(person|people)$/
const ALIVE = /^(person|people|cat|dog|bird|horse)s?$/

/**
 * Whether a cut-out is one whole thing that the photo is of: somebody, an animal, a dish. A sign, what
 * stood around, or a table full of things is not; then the print is laid down as it is.
 */
export const oneThing = (of: Asset | undefined, cut: Asset): boolean => {
  if (Math.max(cut.width ?? 0, cut.height ?? 0) < CUT_LEAST) return false
  const subjects = of?.read?.subjects.slice(0, 2) ?? []
  const labels = (of?.subject?.labels ?? []).map((l) => {
    const [, n, what] = COUNTED.exec(l) ?? [undefined, '1', l]
    return { n: Number(n), what: what! }
  })
  // What the photo has been read as; nothing is known of one that has not been.
  if (!subjects.length && !labels.length) return true
  if (labels.length > 2 || labels.some((l) => l.n > 2)) return false
  // Somebody whose face was not found: a back, or a body that the photo cuts off at the neck.
  if (labels.some((l) => PERSON.test(l.what)) && of?.subject?.source !== 'face') return false
  const alive = subjects.some((s) => LIVING.has(s))
  if (!alive && subjects.some((s) => s !== 'home' && SETTINGS.has(s))) return false
  return alive || subjects.some((s) => FOOD.has(s)) || labels.some((l) => ALIVE.test(l.what))
}

/** A group is at least these, and the one of the shot. */
const GROUP = 3
/** Behind the last one on a wall: two columns of three. */
const WALLED = 6
/** How a photo is laid down. */
const PAGES = ['spill', 'stand', 'bands', 'guests', 'pair', 'full', 'travel', 'back'] as const
type Page = (typeof PAGES)[number]
/** The papers of the pages one after the other: two sheets and the colour (2), never just in turns. */
const GROUNDS = [0, 1, 1, 2, 0, 0, 1, 2]
/** A print that goes by needs this long. */
const TRAVEL: Us = 900_000
/** A piece covers no more than this of one that was there before it. */
const HIDES = 0.36
/** So often one of the cut-outs comes by on the pages of others. */
const GUEST_MOST = 3

export const collage = (st: Stage, seed = 0, held?: number, take = 0): void => {
  const { shots } = st
  const { assets } = st.run
  const papers = papersOf(assets)
  const pieces = new Map<string, PaperPieces | undefined>()
  const own = (s: Shot): PaperPieces | undefined => {
    if (s.moving || s.fixed) return undefined
    const id = s.clip.assetId
    if (!pieces.has(id)) {
      const p = papers.get(id)
      pieces.set(id, p?.cut && !oneThing(assets[id], p.cut) ? { ...p, cut: undefined } : p)
    }
    return pieces.get(id)
  }
  const stills = shots.filter((s) => !s.moving && !s.fixed).length
  const photos = shots.filter((s) => own(s)?.torn)
  const { on: sheets, card } = papersFor(st, sheetsOf(assets), seed)
  if (!sheets.length || !enoughPrints(photos.length, stills)) return
  const rng = seededRng(hashSeed(`${seed}|${shots.map((s) => s.clip.assetId).join()}`))
  const last = shots.at(-1)!

  /** A piece over a shot as a layer of its own, in the colours of the shot it is of. */
  const lay = (
    of: Shot,
    a: Asset,
    on: Shot,
    spot: Spot,
    from: From,
    start = on.e.start,
    end = on.e.end,
  ) => {
    const c = st.layer(of, RUNS.paper, start, end)
    c.assetId = a.id
    c.fit = 'contain'
    // The first frame is what a reel is judged by: its photo lies there, it does not come in.
    const opens = of === on && on === shots[0] && start === on.e.start
    byHand(c, a, spot, opens ? 'there' : from, rng, st.fps)
    return c
  }
  const ground = (on: Shot, name: PaperSheet, start = on.e.start, end = on.e.end): MediaClip => {
    const c = st.layer(photos[0]!, RUNS.sheet, start, end)
    c.assetId = sheetId(name)
    delete c.filter
    c.adjustments = Adjustments.parse({})
    c.fit = 'cover'
    c.transform.x.value = W / 2
    c.transform.y.value = H / 2
    c.transform.scale.value = 1.02
    return c
  }
  /** Torn card behind a print, reaching out past two of its sides. */
  const scrap = (on: Shot, y: number, start = on.e.start, end = on.e.end): MediaClip => {
    const a = assets[scrapId(card)]!
    // Behind another corner each time, and now and then across.
    const [to, up] = [rng.chance(0.5) ? 1 : -1, rng.chance(0.5) ? 1 : -1]
    const spot = {
      x: W / 2 + (60 + 80 * rng.next()) * to,
      y: y + 90 * up * rng.next(),
      w: 1180,
      turn: rng.chance(0.3) ? 12 * up : (68 + 24 * rng.next()) * to,
    }
    const c = lay(photos[0]!, a, on, spot, 'there', start, end)
    c.adjustments = Adjustments.parse({})
    delete c.filter
    return c
  }
  /** Where who or what a shot shows is on the canvas; the upper part, where the head is. */
  const head = (s: Shot): Box | undefined => {
    const b = s.subject
    if (!b) return undefined
    const pose = st.pose(s, s.e.start)
    const [w, h] = [s.w * pose.s, s.h * pose.s]
    const [x, y] = [pose.x + (b.x - 0.5) * w, pose.y + (b.y - 0.5) * h]
    return { x0: x, y0: y, x1: x + b.w * w, y1: y + b.h * h * 0.65 }
  }
  /** Whether one knows who it is by the upper part of a cut-out: the face is there. */
  const known = (s: Shot): boolean => {
    const [a, cut] = [assets[s.clip.assetId]?.subject, own(s)?.cut]
    const b = cut?.paper?.box
    if (!a || !b) return false
    // Where no face was found, one that is upright has it on top.
    return a.source === 'face' ? (a.fy - b.y) / b.h < 0.5 : cut.height! > 1.15 * cut.width!
  }
  /** Whether a cut-out is there as a whole: the frame of the photo cuts it off on one side at most. */
  function entire(s: Shot): boolean {
    const a = own(s)?.cut
    const b = a?.paper?.box
    if (!b) return false
    // Its box has the rim and the room for the shadow round it (the server's `cutPiece`).
    const rim = 1.5 * clamp(0.022 * Math.sqrt(a.width! * a.height!), 7, 20) + 26
    const [x, y] = [(rim / a.width!) * b.w, (rim / a.height!) * b.h]
    const cut = [b.x + x, b.y + y, 1 - b.x - b.w + x, 1 - b.y - b.h + y].filter((v) => v < 0.008)
    return cut.length < 2
  }
  /** Those shown before this one, newest first. */
  const before = (s: Shot): Shot[] =>
    st.once(
      photos
        .filter((x) => x.e.index < s.e.index && x.moment !== s.moment && !panels.has(x.moment))
        .toReversed(),
    )

  /** Who came by as a cut-out, how often, and on which page last. */
  const been = new Map<Shot, { times: number; page: number }>()
  /** On how many pages each moment was seen: a copy of a photo looks like that photo again. */
  const shown = new Map<number, number>()
  /** Moments that had a page to themselves: once is a page, twice the same page again. */
  const alone = new Set<number>()
  let pages = 0
  /** Of these, who may come by on the page of `s`: from the same scene, and not again and again. */
  const visit = (x: Shot): void =>
    void been.set(x, { times: (been.get(x)?.times ?? 0) + 1, page: pages })
  const guests = (s: Shot, from: readonly Shot[], most: number, only = false): Shot[] => {
    const come = from
      .filter((x) => {
        const b = been.get(x)
        return (
          (!b || (b.times < GUEST_MOST && b.page < pages - 1)) &&
          sameScene(assets[x.clip.assetId]?.read, assets[s.clip.assetId]?.read)
        )
      })
      .slice(0, most)
    if (!only) come.forEach(visit)
    return come
  }

  const crowd = held === undefined ? undefined : shots[held + 1]
  /** While the title is up nobody looks over the top, where it is. */
  const titled = st.title ? titleEnd(st) : 0
  /** On which page each way to lay one was there last; where to begin is up to the seed. */
  const used = new Map<Page, number>()
  for (const [i, k] of PAGES.entries()) used.set(k, -1 - ((i + seed) % PAGES.length))
  let turn = 0
  /** Those that had all of the canvas: not again on the next page. */
  const filled = new Set<Shot>()
  /** Pages with two prints: how many, and how many running. */
  const pairs = { all: 0, running: 0 }
  let passed: boolean = false
  /** The last wide one that was there for a moment only, and whether it lies in the upper half. */
  let quick: Shot | undefined
  let high = true
  let since: Us = -1e9
  let side = rng.chance(0.5) ? 1 : -1
  let solo = 0
  const panels = panelPages(st, held, take, (s) => {
    side = -side
    wholeCanvas(s, 0, true)
  })
  for (const s of shots) {
    if (s.fixed || s.e.overlap || !st.free(s.e.start, s.e.end)) continue
    pages++
    const { start, end } = s.e
    const long = end - start
    // Another sheet is another page, but never faster than one can look at it.
    if (start - since >= 480_000) {
      turn++
      since = start
    }
    // The colour is a page of its own now and then, but not next to the one with all of them.
    const near = held !== undefined && Math.abs(s.e.index - held - 1) < 3
    const next = GROUNDS[(turn - 1 + seed) % GROUNDS.length]!
    const tint = next === 2 && !near && s !== shots[0] && s !== last
    const sheet = tint && sheetsOf(assets).includes(card) ? card : sheets[next % sheets.length]!
    side = -side
    const mine = own(s)
    const layers: MediaClip[] = []

    if (held !== undefined && s === shots[held]) {
      // Nothing on it, and nothing else on the canvas.
      wholeCanvas(s, 0)
      filled.add(s)
      st.touched.add(s.clip.id)
      since = -1e9
      continue
    }
    const group = s === crowd && mine?.torn ? familiar(s) : []
    if (group.length >= GROUP) {
      layers.push(...gathered(s, mine!.cut ?? mine!.torn!, group))
      group.forEach(visit)
      since = -1e9
    } else if (long < BRIEF && s !== shots[0] && s !== last && mine?.torn) {
      // Gone in a moment: an upright one has all of the canvas, a wide one is a band across it.
      if (upright(s)) {
        wholeCanvas(s, 0)
        filled.add(s)
        st.touched.add(s.clip.id)
        continue
      }
      if (s.w > s.h) {
        // The one before it stays where it is, so that each is up for twice as long.
        // The first of a run has the last wide one there was: half a page is never empty.
        const was =
          quick?.e.index === s.e.index - 1
            ? quick
            : shots
                .slice(0, s.e.index)
                .findLast((x) => x.w > x.h && x.moment !== s.moment && own(x)?.torn)
        if (was !== quick) high = true
        const up: boolean = was ? !high : true
        // Both go on the same way, and the one that stays from where it was.
        const go = (0.04 * long) / 1000
        for (const [x, top] of [...(was ? ([[was, high]] as const) : []), [s, up] as const]) {
          const a = own(x)!.torn!
          const c = lay(x, a, s, { x: W / 2, y: top ? 500 : 1420, w: 1130, turn: 0 }, 'there')
          const from = W / 2 + (x === s ? -go : 0)
          c.transform.x = {
            value: r1(from),
            keyframes: [key(0, r1(from)), key(long, r1(from + go))],
          }
          c.transform.y.keyframes = []
          layers.push(c)
        }
        layers[0]!.backdrop = PAPER_COLOURS[sheet]
        ;[quick, high] = [s, up]
      } else {
        const w = within(mine.torn, 1060, 1500)
        layers.push(
          ground(s, sheet),
          lay(s, mine.torn, s, { x: W / 2, y: 960, w, turn: 0 }, 'there'),
        )
      }
    } else if (s === last && held !== undefined && photos.length > WALLED && mine?.torn) {
      // All of them at once for a beat, and on the next one it has the canvas.
      const go = st.frame(
        Math.min(
          st.run.beats.find((b) => b >= start + Math.min(0.24 * long, 420_000)) ?? end,
          start + long * 0.5,
        ),
      )
      layers.push(...wall(s, go))
      wholeCanvas(s, go - start)
    } else if (s === last && held !== undefined && mine?.torn) {
      // Laid down once more, and on the beat it has the canvas.
      const go = st.frame(
        Math.min(
          st.run.beats.find((b) => b >= start + Math.min(0.42 * long, 700_000)) ?? end,
          start + long * 0.5,
        ),
      )
      stand(s, mine, sheet, layers, go)
      wholeCanvas(s, go - start)
    } else if (s === last) {
      // Everything on one page, and then this one has all of the canvas.
      const all = st.once(photos, [s]).slice(-MOST)
      const go = st.frame(
        Math.min(
          st.run.beats.find((b) => b >= start + 0.5 * long) ?? end,
          start + Math.max(0.5 * long, long - 1_600_000),
        ),
      )
      const round = mine?.cut && go - start >= SECOND ? familiar(s) : []
      const every = clamp(Math.floor((go - start - 420_000) / all.length), 0, 170_000)
      if (round.length >= GROUP) {
        layers.push(...gathered(s, mine!.cut!, round, go))
        wholeCanvas(s, go - start)
      } else if (go - start >= 420_000 && all.length > 2) {
        // The coloured sheet comes with who lies on it, never empty.
        layers.push(ground(s, sheet, start, go))
        if (mine?.torn) layers.push(scrap(s, 940, start, go))
        // The one of this shot is there in the middle, and the others come round it.
        const others = all.filter((x) => x !== s)
        const spots = spread(others.length, rng)
        const piece = (x: Shot): Asset => {
          const p = own(x)!
          return p.cut && (known(x) || entire(x)) ? p.cut : p.torn!
        }
        others.forEach((x, i) => {
          const a = i % 3 === 2 ? own(x)!.torn! : piece(x)
          const spot = spots[i]!
          const w = within(a, spot.w, 580)
          // The first three are there at once: it begins with a page and not with one print.
          const at = i < 3 ? start : st.frame(start + every * (i - 1))
          layers.push(lay(x, a, s, { ...spot, w }, every ? 'above' : 'there', at, go))
        })
        if (mine?.torn) {
          const a = piece(s)
          const spot = { x: W / 2, y: 940, w: within(a, 820, 780), turn: -2 * side }
          layers.push(lay(s, a, s, spot, 'there', start, go))
        }
        if (!s.moving) wholeCanvas(s, go - start)
      }
    } else if (!mine?.torn) {
      // A video plays on by itself, with pieces of the photos around it stuck to its edges.
      layers.push(...edges(s, guests(s, before(s), 2)))
    } else {
      // One that was on two pages has been seen, as long as there are others.
      const seen = before(s)
      const fresh = seen.filter((x) => (shown.get(x.moment) ?? 0) < 2)
      const old = panels.size
        ? fresh.filter((x) => x.e.index < s.e.index - 1)
        : fresh.length
          ? fresh
          : seen
      const up = mine.cut && risen(s, mine.cut)
      const come = start >= titled ? guests(s, old.filter(known), 2, true) : []
      const flat = s.w > 1.15 * s.h
      const after = shots[s.e.index + 1]
      // Beside one that had all of the canvas just before it would only be there again.
      const two = beside(
        s,
        old.filter((x) => !filled.has(x) || x.e.index < s.e.index - 3).slice(0, 2),
      )
      const three = flat
        ? bands(
            s,
            old.filter((x) => x.w > 1.15 * x.h),
          )
        : undefined
      const back = flat
        ? behind(
            s,
            old.filter((x) => x.w > x.h && x.e.index < s.e.index - 1),
          )
        : undefined
      // What this photo can be laid as; of those the one that was not there for longest.
      const can: Page[] = [
        // A wide one by itself leaves most of the page bare.
        ...(mine.cut && !flat && !alone.has(s.moment) ? (['stand'] as const) : []),
        // It opens on paper.
        ...(up && s !== shots[0] ? (['spill'] as const) : []),
        ...(come.length ? (['guests'] as const) : []),
        ...(three ? (['bands'] as const) : []),
        ...(two && pairs.running < 2 && pairs.all < Math.max(1, Math.floor(shots.length / 3))
          ? (['pair'] as const)
          : []),
        ...(back ? (['back'] as const) : []),
        // Never beside the one that is held, which has the canvas too.
        ...(upright(s) &&
        (!mine.cut || alone.has(s.moment)) &&
        s !== shots[0] &&
        Math.abs(s.e.index - (held ?? -9)) > 1
          ? (['full'] as const)
          : []),
        // It is there as a whole on the page after it.
        ...(flat &&
        (!mine.cut || (s === shots[0] && !st.title)) &&
        long >= TRAVEL &&
        after &&
        after !== last &&
        after !== shots[held ?? -1]
          ? (['travel'] as const)
          : []),
      ]
      const unused = (k: Page): number =>
        pages -
        used.get(k)! +
        (k === 'spill' ? 2 : 0) +
        (passed && (k === 'pair' || k === 'bands') ? 99 : 0) +
        // A wide one alone at the start is mostly paper, unless there is a title on it.
        (k === 'travel' && s === shots[0] && !st.title ? 99 : 0)
      const kind =
        can.toSorted((x, y) => unused(y) - unused(x))[0] ??
        (alone.has(s.moment) || (flat && old.length) ? 'guests' : 'stand')
      passed = kind === 'travel'
      used.set(kind, pages)
      pairs.running = kind === 'pair' ? pairs.running + 1 : 0
      if (kind === 'pair') pairs.all++
      if (kind === 'full' || kind === 'spill') filled.add(s)
      if (kind === 'full') {
        wholeCanvas(s, 0)
        st.touched.add(s.clip.id)
        continue
      }
      if (kind === 'stand') {
        alone.add(s.moment)
        stand(s, mine, sheet, layers)
      } else if (kind === 'spill') layers.push(...edges(s, guests(s, old, 1)), up!)
      else if (kind === 'pair') {
        const from = side > 0 ? 'right' : 'left'
        // Two of one size, and the next time a large one with a small one on its corner.
        const corner = pairs.all % 2 ? undefined : cornered(s, two!.x)
        const { x, at, on } = corner ?? two!
        layers.push(ground(s, sheet))
        if (corner)
          layers.push(
            lay(s, mine.torn, s, on, 'there'),
            // Under a wide one the page would be empty until it comes.
            flat
              ? lay(x, own(x)!.torn!, s, at, 'above')
              : lay(x, own(x)!.torn!, s, at, from, landings(start, start + long * 0.45, 1)[0]!),
          )
        else layers.push(lay(x, own(x)!.torn!, s, at, 'there'), lay(s, mine.torn, s, on, 'above'))
      } else if (kind === 'bands') {
        // Three wide ones one under the other: no paper at all.
        const { over, under, on } = three!
        layers.push(
          lay(over.x, own(over.x)!.torn!, s, over.at, 'there'),
          lay(under.x, own(under.x)!.torn!, s, under.at, 'there'),
          lay(s, mine.torn, s, on, side > 0 ? 'right' : 'left'),
        )
      } else if (kind === 'back') {
        const c = st.layer(back!.x, RUNS.sheet, start, end)
        c.motionOrigin = clone(st.run.origin)
        // It goes on sideways: a photo that grows all the time is much more to save.
        const all = filling(back!.x, FULL, 1.06)
        const room = Math.max(0, (back!.x.w * all.s - W) / 2 - Math.abs(all.x - W / 2) - 2)
        const go = Math.min(room, 0.02 * (long / 1000))
        setPoses(c, [
          { t: 0, pose: { ...all, x: all.x - side * go } },
          { t: long, pose: { ...all, x: all.x + side * go } },
        ])
        layers.push(c, lay(s, mine.torn, s, back!.on, 'above'))
      } else if (kind === 'travel') {
        // Larger than the page: it goes by from one edge to the other, whole on the way.
        const w = (1500 * mine.torn.width!) / mine.torn.height!
        const c = lay(s, mine.torn, s, { x: W / 2, y: 960, w, turn: 0 }, 'there')
        const far = Math.min((w - W) / 2 + 20, (0.42 * long) / 1000 / 2)
        c.transform.x = {
          value: r1(W / 2 + side * far),
          keyframes: [
            key(0, r1(W / 2 + side * far)),
            key(st.frame(long), r1(W / 2 - side * far), 'easeInOut'),
          ],
        }
        c.transform.y = { value: 960, keyframes: [] }
        layers.push(ground(s, sheet), c)
      } else {
        layers.push(ground(s, sheet))
        for (const x of come) visit(x)
        const a = mine.torn
        const w = within(a, 1060, 1240)
        // A wide one leaves room for the print before it, which stays lying at the foot.
        const foot = tall(a, w) < 1000 ? old.find((x) => !come.includes(x)) : undefined
        const y = foot ? 340 + tall(a, w) / 2 : 1000
        if (foot) {
          const b = own(foot)!.torn!
          const v = within(b, 1000, 1000)
          const at = { x: W / 2 - 30 * side, y: H - 40 - tall(b, v) / 2, w: v, turn: 3 * side }
          layers.push(lay(foot, b, s, at, 'there'))
        }
        // Others look over its upper edge, with their faces above it.
        come.forEach((x, i) => {
          const c = own(x)!.cut!
          const v = within(c, 560, 560)
          const high = Math.min(0.62 * tall(c, v), y - tall(a, w) / 2 - 30)
          layers.push(
            lay(
              x,
              c,
              s,
              {
                x: W / 2 + (i ? -side : side) * 285,
                y: y - tall(a, w) / 2 - high + tall(c, v) / 2,
                w: v,
                turn: (i ? -side : side) * 6,
              },
              'there',
            ),
          )
        })
        layers.push(lay(s, a, s, { x: W / 2, y, w, turn: -2.2 * side }, 'above'))
      }
    }
    const on = new Set([s.moment])
    for (const c of layers) {
      const of = shots.find((x) => x.clip.assetId === assets[c.assetId]?.paper?.of)
      if (of) on.add(of.moment)
    }
    for (const m of on) shown.set(m, (shown.get(m) ?? 0) + 1)
    if (layers.length) st.lay(layers, s)
  }

  /** Whether a photo can have all of the canvas and still show what it is of. */
  function upright(s: Shot): boolean {
    return s.h > s.w && (!s.subject || s.subject.w * s.w <= W * 1.05)
  }

  /** The photo on all of the canvas from then on, whoever it is of in the middle, slowly nearer. */
  function wholeCanvas(s: Shot, from: Us, vary = panels.size > 0): void {
    const b = s.subject
    const [w, long] = [s.w * Math.max(W / s.w, H / s.h), s.clip.duration - from]
    // A 3:4 portrait is wider than a vertical canvas too. Treating every
    // portrait as a landscape made whole sequences pan by the same 76 px.
    const mode = vary ? solo++ % 3 : 0
    if (w > 1.3 * W && !s.moving && (mode === 0 || s.w > s.h)) {
      // Of a wide one there is more at the sides: it goes by, over everybody who is in it.
      const mid = (b ? b.x + b.w / 2 : s.fx) * w
      const wish = b ? Math.max(0.07 * W, b.w * w * 1.1 - W) / 2 : 0.07 * W
      const far = Math.min(wish, ((vary ? 0.075 : 0.21) * long) / 1000)
      const pose = (to: number): Pose => ({
        ...filling(s, FULL),
        x: clamp(W / 2 - (mid + to * far - w / 2), W - w / 2, w / 2),
      })
      s.clip.motionOrigin = clone(st.run.origin)
      setPoses(s.clip, [
        { t: 0, pose: pose(-side) },
        ...(from ? [{ t: from, pose: pose(-side) }] : []),
        { t: s.clip.duration, pose: pose(side) },
      ])
      return
    }
    // Where all of them can be seen they are; else what was found to look at.
    const fx = b && b.w * s.w <= W * 1.1 ? b.x + b.w / 2 : s.fx
    const at = (zoom: number) => filling({ ...s, fx }, FULL, zoom)
    const zoom = vary ? 1 + Math.min(0.07, long * 0.000000075) : 1.07
    const open = at(mode === 2 ? zoom : 1)
    s.clip.motionOrigin = clone(st.run.origin)
    setPoses(s.clip, [
      { t: 0, pose: open },
      ...(from ? [{ t: from, pose: open }] : []),
      { t: s.clip.duration, pose: at(mode === 2 ? 1 : zoom) },
    ])
  }

  /** The print, and who is in it standing up out of it. */
  function stand(
    s: Shot,
    p: PaperPieces,
    sheet: PaperSheet,
    layers: MediaClip[],
    to = s.e.end,
  ): void {
    layers.push(ground(s, sheet, s.e.start, to))
    const a = p.torn!
    const w = within(a, 1060, 1360)
    const y = p.cut ? 860 : 950
    layers.push(scrap(s, y + 60, s.e.start, to))
    layers.push(
      lay(s, a, s, { x: W / 2 - 40 * side, y, w, turn: 3 * side }, 'above', s.e.start, to),
    )
    if (!p.cut) return
    const long = to - s.e.start
    const beat = st.run.beats.find((b) => b >= s.e.start + 300_000) ?? s.e.start + 400_000
    const at =
      long >= SECOND + 200_000 ? st.frame(Math.min(beat, s.e.start + long * 0.5)) : s.e.start
    const spot = over(s, a, p.cut, { x: W / 2 - 40 * side, y, w })
    layers.push(
      lay(
        s,
        p.cut,
        s,
        { ...spot, turn: -1.5 * side },
        at === s.e.start ? 'above' : 'below',
        at,
        to,
      ),
    )
  }

  /**
   * Where a cut-out lies over the print of its own photo: larger, and on the very place where it
   * is in the print, so that nobody is there twice.
   */
  function over(s: Shot, print: Asset, cut: Asset, at: Omit<Spot, 'turn'>): Omit<Spot, 'turn'> {
    const box = cut.paper?.box ?? { x: 0, y: 0, w: 1, h: 1 }
    const part = printed(assets[s.clip.assetId]!)
    const mid = {
      x: at.x + ((box.x + box.w / 2 - part.x) / part.w - 0.5) * at.w,
      y: at.y + ((box.y + box.h / 2 - part.y) / part.h - 0.5) * tall(print, at.w),
    }
    const small = (box.w / part.w) * at.w
    const w = Math.max(1.15 * small, Math.min(2.6 * small, within(cut, 1000, 1120)))
    // A little towards the middle of the page: what is under it stays under it.
    const [dx, dy] = [(w - small) * 0.1, (tall(cut, w) - tall(cut, small)) * 0.1]
    return { x: clamp(W / 2, mid.x - dx, mid.x + dx), y: clamp(1040, mid.y - dy, mid.y + dy), w }
  }

  /** How much of a piece there one laid on it hides; all of it when that is a face. */
  function hides(a: Asset, at: Spot, on: Box): number {
    const [all, face] = [boxOf(a, at), faceOn(a, at)]
    if (face && shared(face, on) > 0.15 * (face.x1 - face.x0) * (face.y1 - face.y0)) return 1
    return shared(all, on) / ((all.x1 - all.x0) * (all.y1 - all.y0))
  }

  /** One of these lies there already and this one lands beside it; both as large as goes. */
  function beside(s: Shot, of: readonly Shot[]): { x: Shot; at: Spot; on: Spot } | undefined {
    const b = own(s)!.torn!
    for (const x of of) {
      const a = own(x)!.torn!
      const high = tall(a, 1) + tall(b, 1)
      // Two tall ones lie over each other's corner, where that hides nobody.
      for (const more of high > 2.2 ? [1.16, 1.08, 1] : [1]) {
        const w = Math.min(1040, ((H - 60) * more) / high)
        const v = Math.min(1020, w)
        const [m, n] = [tall(a, v), tall(b, w)]
        const top = Math.max(30, (H - m - n) / 2 + 20)
        const to = (z: number): number => (side > 0 ? z / 2 + 24 : W - z / 2 - 24)
        const at = { x: to(v), y: top + m / 2, w: v, turn: -3 * side }
        const on = { x: W - to(w), y: H - top - n / 2, w, turn: 2.4 * side }
        if (hides(a, at, boxOf(b, on)) < HIDES) return { x, at, on }
      }
    }
    return undefined
  }

  /** This one large, and that one smaller on the corner where it hides least of it. */
  function cornered(s: Shot, x: Shot): { x: Shot; at: Spot; on: Spot } | undefined {
    const [a, b] = [own(x)!.torn!, own(s)!.torn!]
    const w = within(b, 1040, 1320)
    const v = within(a, x.w > x.h ? 860 : 700, 760)
    const [m, n] = [tall(a, v), tall(b, w)]
    // As much of it beside the large one as the page has room for.
    const all = Math.min(H - 80, n + 0.72 * m)
    const top = (H - all) / 2
    const ways = [1, -1].flatMap((up) =>
      [side, -side].map((to) => {
        const on = { x: W / 2, y: up > 0 ? top + n / 2 : H - top - n / 2, w, turn: -1.6 * side }
        const at = {
          x: W / 2 + to * (W / 2 - v / 2 - 24),
          y: up > 0 ? H - top - m / 2 : top + m / 2,
          w: v,
          turn: 5 * to,
        }
        return { x, at, on, hidden: hides(b, on, boxOf(a, at)) }
      }),
    )
    const best = ways.toSorted((p, q) => p.hidden - q.hidden)[0]!
    return best.hidden < HIDES ? best : undefined
  }

  /** Two of these at the top and at the foot, over the whole width, and this one between them. */
  function bands(s: Shot, of: readonly Shot[]) {
    const [b, w] = [own(s)!.torn!, 1010]
    const on = { x: W / 2, y: H / 2, w, turn: 1.2 * side }
    const near = of.slice(0, 3)
    for (const x of near)
      for (const y of near) {
        if (x === y) continue
        const [m, n] = [own(x)!.torn!, own(y)!.torn!]
        const over = { x, at: { x: W / 2, y: tall(m, 1150) / 2 - 80, w: 1150, turn: -1 * side } }
        const under = { x: y, at: { x: W / 2, y: H - tall(n, 1150) / 2 + 80, w: 1150, turn: side } }
        const front = boxOf(b, on)
        if (Math.max(hides(m, over.at, front), hides(n, under.at, front)) < HIDES)
          return { over, under, on }
      }
    return undefined
  }

  /** One of these over the whole canvas, and this one as a print on it where it hides nobody. */
  function behind(s: Shot, of: readonly Shot[]): { x: Shot; on: Spot } | undefined {
    const b = own(s)!.torn!
    const w = within(b, 960, 860)
    for (const x of of) {
      const pose = filling(x, FULL, 1.05)
      const f = assets[x.clip.assetId]?.subject
      const [u, v] = [x.w * pose.s, x.h * pose.s]
      const [fx, fy] = [pose.x + ((f?.fx ?? 0) - 0.5) * u, pose.y + ((f?.fy ?? 0) - 0.5) * v]
      for (const y of [1380, 540]) {
        const on = { x: W / 2, y, w, turn: 2.5 * side }
        const { y0, y1 } = boxOf(b, on)
        if (!f || fx < 0 || fx > W || fy < y0 - 120 || fy > y1 + 120) return { x, on }
      }
    }
    return undefined
  }

  function near(s: Shot): number {
    const b = assets[s.clip.assetId]?.subject
    return b ? Number(b.source === 'face') + b.h : 0
  }

  /** Whom one has seen by then and knows again: a face, or a thing that is there as a whole. */
  function familiar(s: Shot): Shot[] {
    return (
      before(s)
        .filter(
          (x) => !!own(x)?.cut && (known(x) || entire(x)) && (been.get(x)?.times ?? 0) < GUEST_MOST,
        )
        // Who is near and looks at us before the others.
        .toSorted((x, y) => near(y) - near(x))
    )
  }

  /** When `n` pieces land from `from` to `to`: on the beats and between them, some together. */
  function landings(from: Us, to: Us, n: number): Us[] {
    const { beats } = st.run
    const on = beats
      .flatMap((b, i) => [b, ...(beats[i + 1] ? [(b + beats[i + 1]!) / 2] : [])])
      .filter((b) => b > from + 60_000 && b <= to)
    const at = on.length > 1 ? on : [0.3, 0.6, 1].map((k) => from + k * (to - from))
    // The last one lands by itself.
    const step = (at.length - 1) / Math.max(1, n - 1)
    return Array.from({ length: n }, (_, i) => st.frame(at[Math.floor(i * step + 1e-6)]!))
  }

  /** The end of many: more of them on every beat until the canvas is full, and this one last. */
  function wall(s: Shot, end: Us): MediaClip[] {
    const { start } = s.e
    const all = st.once(photos, [s]).filter((x) => x !== s)
    const flat = (x: Shot): boolean => x.w > 1.15 * x.h
    // Two columns, and as many rows as prints of the shape most of them have fill.
    const wides = all.filter(flat).length > all.length / 2
    const rows = WALLED / 2
    const on = all.toSorted(
      (x, y) =>
        (panels.size ? (shown.get(x.moment) ?? 1) - (shown.get(y.moment) ?? 1) : 0) ||
        Number(flat(y) === wides) - Number(flat(x) === wides),
    )
    const { cut, torn } = own(s)!
    // A wide one is seen as a whole here, before the canvas takes the middle of it.
    const front = cut && known(s) && upright(s) ? cut : torn!
    const layers = [
      ...on.slice(0, WALLED).map((x, i) => {
        const a = own(x)!.torn!
        const spot = {
          x: W * (i % 2 ? 0.75 : 0.25) + (rng.next() - 0.5) * 50,
          y: ((Math.floor(i / 2) + 0.5) * H) / rows + (rng.next() - 0.5) * 50,
          w: Math.max(within(a, 620, (1.2 * H) / rows), wides ? 700 : 0),
          turn: (rng.next() - 0.5) * 9,
        }
        return lay(x, a, s, spot, 'there', start, end)
      }),
      // Over the seam of two rows, where it hides least of each.
      lay(
        s,
        front,
        s,
        {
          x: W / 2,
          y: wides ? H / 2 : (H * 2) / 3,
          w: within(front, 760, wides ? 820 : 880),
          turn: -2 * side,
        },
        'above',
        start,
        end,
      ),
    ]
    layers[0]!.backdrop = PAPER_COLOURS[card]
    return layers
  }

  /** On a paper of the strongest colour: whom one has seen, all at once, and this one before them. */
  function gathered(s: Shot, cut: Asset, all: Shot[], end = s.e.end): MediaClip[] {
    // The arrangement of this take, unless another one shows more of them.
    // A low one stands in the middle, or that would be empty.
    const low = tall(cut, within(cut, 1040, 1080)) < 900
    const ways = (low ? [1] : [0, 2, 1].map((k) => (take + k) % 3)).map((k) =>
      k === 1 ? piled(cut, all) : arranged(cut, all, k ? 2 : 0),
    )
    const most = Math.max(...ways.map((x) => x.pieces.length))
    const { mine, pieces } = ways.find((x) => x.pieces.length >= Math.min(4, most))!
    const { start } = s.e
    // The one of this shot and two more are there from the cut on, the others come round them.
    const at = landings(start, start + 0.7 * (end - start), pieces.length)
    at.fill(start, 0, 2)
    return [
      ground(s, sheetsOf(assets).includes(card) ? card : sheets[0]!, start, end),
      ...pieces.map((p, i) =>
        lay(
          p.x,
          own(p.x)!.cut!,
          s,
          { ...p.at, turn: (p.at.x < W / 2 ? -1 : 1) * (4 + rng.next() * 6) },
          'above',
          at[i]!,
          end,
        ),
      ),
      lay(s, cut, s, mine, 'there', start, end),
    ]
  }

  /** A pile of stickers: this one in the middle, the others touching it above and below. */
  function piled(cut: Asset, all: readonly Shot[]) {
    const w = within(cut, 1040, 860)
    const high = tall(cut, w)
    const mine: Spot = { x: W / 2, y: H / 2, w, turn: 2 * side }
    const pieces: { x: Shot; at: Omit<Spot, 'turn'> }[] = []
    /** How far each corner of the page is filled, counted from the middle. */
    const full = new Map([-1, 1].flatMap((to) => [-1, 1].map((up) => [`${to}${up}`, high / 2])))
    for (const x of all.slice(0, 6)) {
      const a = own(x)!.cut!
      const corners = [-1, 1].flatMap((to) => [-1, 1].map((up) => ({ to, up })))
      const ways = corners.flatMap(({ to, up }) =>
        [1, 0.86, 0.74].flatMap((size) => {
          const from = full.get(`${to}${up}`)!
          const v = within(a, 620, clamp((H / 2 - from) / 0.84, 340, 700)) * size
          const h = tall(a, v)
          // Over the edge of what is there, which lies on its feet and not on its head.
          const y = H / 2 + up * (from + h / 2 - (up < 0 ? 0.16 : 0.06) * h)
          const at = { x: W / 2 + to * side * (W / 2 - v / 2 - 6), y, w: v }
          const face = faceOn(a, at)
          const page = { x0: 30, y0: 60, x1: W - 30, y1: H - 60 }
          const area = face ? (face.x1 - face.x0) * (face.y1 - face.y0) : 0
          const inside = !face || shared(face, page) > 0.9 * area
          const free = [
            { a: cut, at: mine },
            ...pieces.map((p) => ({ a: own(p.x)!.cut!, at: p.at })),
          ]
            // It is laid under the one in the middle, and over the ones before it.
            .every(({ a: b, at: o }, i) => {
              const [under, on] = i ? [faceOn(b, o), boxOf(a, at)] : [face, boxOf(b, o)]
              return (
                !under || shared(under, on) < 0.12 * (under.x1 - under.x0) * (under.y1 - under.y0)
              )
            })
          const seen = shared(boxOf(a, at), { x0: 0, y0: 0, x1: W, y1: H }) > 0.94 * v * h
          return inside && free && seen ? [{ key: `${to}${up}`, from, h, at, size }] : []
        }),
      )
      const best = ways.toSorted((p, q) => p.from - q.from || q.size - p.size)[0]
      if (!best) continue
      full.set(best.key, best.from + 0.9 * best.h)
      pieces.push({ x, at: best.at })
    }
    return { mine, pieces }
  }

  /** One way to lay a group so that as many as possible can be seen with their faces. */
  function arranged(cut: Asset, all: readonly Shot[], way: 0 | 2) {
    // Round the one of this shot, those further back first.
    const places = [
      [
        { x: 250, y: 420 },
        { x: 800, y: 380 },
        { x: 190, y: 1010 },
        { x: 890, y: 980 },
        { x: 540, y: 270 },
      ],
      [
        { x: 270, y: 1500 },
        { x: 800, y: 1290 },
        { x: 850, y: 1660 },
        { x: 210, y: 1180 },
      ],
    ][way ? 1 : 0]!.map((q) => ({ ...q, x: side > 0 ? q.x : W - q.x }))
    const w = within(cut, 1040, 1080)
    const high = tall(cut, w)
    const mine: Spot = {
      x: W / 2,
      y: way === 0 ? Math.max(1320, 1860 - high / 2) : Math.max(620, high / 2 + 90),
      w,
      turn: 2 * side,
    }
    const front = boxOf(cut, mine)
    const size = (x: Shot): number => within(own(x)!.cut!, 560, 620)
    /** How much of a face there the ones before it cover. */
    const hidden = (order: readonly Shot[]): number[] =>
      order.map((x, i) => {
        const a = own(x)!.cut!
        const face = faceOn(a, { ...places[i]!, w: size(x) })
        if (!face) return 0
        const over = order
          .slice(i + 1)
          .map((o, k) => boxOf(own(o)!.cut!, { ...places[i + 1 + k]!, w: size(o) }))
        const area = (face.x1 - face.x0) * (face.y1 - face.y0)
        const off = area - shared(face, { x0: 0, y0: 0, x1: W, y1: H })
        return ([front, ...over].reduce((n, b) => n + shared(face, b), 0) + off) / area
      })
    let best = all.slice(0, places.length)
    let least = Infinity
    const cost = (order: readonly Shot[]): number => hidden(order).reduce((n, v) => n + v * v, 0)
    for (const order of orders(best)) {
      const c = cost(order)
      if (c < least - 1e-6) [best, least] = [order, c]
    }
    const seen = hidden(best).map((v) => v < 0.4)
    const pieces = best.flatMap((x, i) =>
      seen[i] ? [{ x, at: { ...places[i]!, w: size(x) } }] : [],
    )
    return { mine, pieces }
  }

  /** Where the face of whoever a piece shows is on the canvas, as far as one can tell. */
  function faceOn(a: Asset, at: Pick<Spot, 'x' | 'y' | 'w'>): Box | undefined {
    const of = assets[a.paper?.of ?? '']
    const b = of?.subject
    if (!b || !of.width || !of.height) return undefined
    const part = a.paper?.box ?? printed(of)
    const [w, h] = [at.w, tall(a, at.w)]
    const px = (x: number): number => at.x - w / 2 + ((x - part.x) / part.w) * w
    const py = (y: number): number => at.y - h / 2 + ((y - part.y) / part.h) * h
    return faceIn(
      { x0: px(b.x), y0: py(b.y), x1: px(b.x + b.w), y1: py(b.y + b.h) },
      px(b.fx),
      py(b.fy),
    )
  }

  /** Over the photo itself: its subject in the same place, a little larger, cut out. */
  function risen(s: Shot, a: Asset): MediaClip | undefined {
    const pose = st.pose(s, s.e.start)
    const box = a.paper?.box ?? { x: 0, y: 0, w: 1, h: 1 }
    const [w, h] = [s.w * pose.s, s.h * pose.s]
    const grown = 1.12
    const spot = {
      x: pose.x + (box.x + box.w / 2 - 0.5) * w,
      y: pose.y + (box.y + box.h / 2 - 0.5) * h - 0.04 * box.h * h,
      w: box.w * w * grown,
      turn: 1.6 * side,
    }
    const high = tall(a, spot.w)
    const all = {
      x0: spot.x - spot.w / 2,
      x1: spot.x + spot.w / 2,
      y0: spot.y - high / 2,
      y1: spot.y + high / 2,
    }
    // Cut off by the frame, or filling it, nobody rises out of anything.
    const seen = shared(all, { x0: 0, y0: 0, x1: W, y1: H })
    if (seen < 0.72 * spot.w * high || seen > 0.66 * W * H) return undefined
    const long = s.e.end - s.e.start
    const at = long >= SECOND ? st.frame(s.e.start + Math.min(260_000, long * 0.3)) : s.e.start
    return lay(s, a, s, spot, 'above', at)
  }

  /** Pieces that reach in over the edges of the frame. */
  function edges(s: Shot, of: readonly Shot[]): MediaClip[] {
    const face = head(s)
    const taken: Box[] = []
    return of.map((x) => {
      const p = own(x)!
      // Without a face in it a cut-out is a piece of something: then the whole print.
      const a = p.cut && known(x) ? p.cut : p.torn!
      const w = within(a, 560, 600)
      const h = tall(a, w)
      const [spot] = [1400, 400]
        .flatMap((y) => [side, -side].map((to) => ({ y, to, x: to > 0 ? W - w * 0.4 : w * 0.4 })))
        .map((c) => {
          const box = { x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y - h / 2, y1: c.y + h / 2 }
          const over =
            (face ? shared(box, face) : 0) + 4 * taken.reduce((n, b) => n + shared(box, b), 0)
          return { ...c, box, over }
        })
        // Not where the face or the thing of this picture is.
        .toSorted((m, n) => m.over - n.over)
      taken.push(spot!.box)
      return lay(
        x,
        a,
        s,
        { x: spot!.x, y: spot!.y, w, turn: 8 * spot!.to },
        spot!.to > 0 ? 'right' : 'left',
      )
    })
  }

  if (!st.touched.size) return
  /** Who is on the canvas while the title is up, and how much it matters: a face above all. */
  const heads = (to: Us): { box: Box; long: number }[] =>
    shots
      .filter((s) => s.e.start < to)
      .flatMap((s) => {
        const long = Math.min(s.e.end, to) - s.e.start
        const pieces = st.p.tracks
          .flatMap((t) => (t.kind === 'overlay' ? t.clips : []))
          .flatMap((c) => {
            const a = 'assetId' in c && c.assetId ? assets[c.assetId] : undefined
            if (c.type !== 'image' || !a?.paper?.of) return []
            if (c.start < s.e.start || c.start >= s.e.end) return []
            const pose = poseAt(c, c.duration)
            const at = { x: pose.x, y: pose.y, w: wide(a) * pose.s }
            const face = faceOn(a, at)
            return [
              ...(face ? [{ box: face, long: 6 * long }] : []),
              ...(a.paper.as === 'cut' ? [{ box: boxOf(a, at), long }] : []),
            ]
          })
        const alone = head(s)
        return pieces.length ? pieces : alone ? [{ box: alone, long: 6 * long }] : []
      })
  labels(st, heads)
}

/** Places all over a page for `n` pieces around its middle, in the order they are laid. */
const spread = (n: number, rng: Rng): Spot[] => {
  const upper = Math.ceil(n / 2)
  const cells = Array.from({ length: n }, (_, i) => {
    const [row, col, many] = i < upper ? [0, i, upper] : [1, i - upper, n - upper]
    return {
      x: (W * (col + 0.5)) / many + (rng.next() - 0.5) * 50,
      y: (row ? 1580 : 330) + (rng.next() - 0.5) * 60,
      w: many <= 2 ? 640 : many === 3 ? 500 : 420,
      turn: (rng.next() - 0.5) * 16,
    }
  })
  return rng.shuffle(cells)
}

/** The title is up until the cut after one has read it; one nobody asked for on its page only. */
const titleEnd = (st: Stage): Us => {
  if (!st.asked) return st.shots[0]!.e.end
  const end = st.shots.at(-1)!.e.end
  const least = Math.max(1_300_000, st.reading)
  return st.frame(
    Math.min(
      st.shots.find((s) => s.e.start >= least)?.e.start ?? end,
      Math.max(least, Math.round(end * 0.5)),
    ),
  )
}

/** The title on strips of paper, one line each, laid down one after the other. */
const labels = (st: Stage, heads: (to: Us) => { box: Box; long: number }[]): void => {
  if (!st.title) return
  st.takeTitle()
  if (!st.asked && titleEnd(st) < 0.75 * st.reading) return
  const words = st.title.trim().split(/\s+/)
  // Half a date reads as another one.
  const n =
    st.asked || /\d/.test(st.title) || words.length <= 1 || st.title.length <= 14
      ? 1
      : words.length <= 4
        ? 2
        : 3
  const lines: string[] = []
  // Lines about as long as each other.
  const each = st.title.length / n
  let left = [...words]
  for (let i = 0; i < n && left.length; i++) {
    let line = left.shift()!
    while (left.length > n - i - 1 && (i === n - 1 || line.length + left[0]!.length / 2 < each))
      line += ` ${left.shift()!}`
    lines.push(line)
  }
  const to = titleEnd(st)
  const longest = Math.max(...lines.map((l) => l.length))
  const size = clamp(Math.min(Math.floor(1450 / longest), Math.floor(190 / lines.length)), 60, 116)
  const high = size * 1.62
  const all = high * lines.length
  const reach = Math.min(500, longest * size * 0.33 + 90)
  const over = heads(to)
  // Where it lies on nobody's face and on as little of them as there is a place for: from below
  // the phone's own bar to above what the apps write at the bottom.
  const cost = (y: number): number =>
    over.reduce(
      (n, { box, long }) =>
        n +
        long *
          shared(box, { x0: W / 2 - reach, x1: W / 2 + reach, y0: y - all / 2, y1: y + all / 2 }),
      0,
    )
  let middle = 120 + all / 2
  for (let y = middle; y <= 1600 - all / 2; y += 40) if (cost(y) < cost(middle) * 0.98) middle = y
  const top = middle - all / 2
  lines.forEach((text, i) => {
    const dark = i % 2 === 1
    const style: Partial<TextStyle> = {
      fontFamily: 'Permanent Marker',
      fontWeight: 400,
      fontSize: size,
      lineHeight: 1,
      align: 'center',
      color: dark ? '#F8F4EA' : '#1C1A18',
      backgroundColor: dark ? '#1C1A18' : '#F8F4EA',
      backgroundPadding: Math.round(size * 0.2),
      backgroundRadius: 3,
      strokeWidth: 0,
      shadowColor: '#00000000',
      maxWidth: 1000,
    }
    const clip = st.label(text, st.frame(i * 130_000), to, style)
    clip.transform.x.value = W / 2 + (i % 2 ? 60 : -50) * Number(lines.length > 1)
    clip.transform.y.value = Math.round(top + high * (i + 0.5))
    clip.transform.rotation.value = i % 2 ? 2 : -2.5
  })
}
