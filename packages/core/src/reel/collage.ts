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
import { clamp, driftOf, H, key, poseAt, r1, r4, RUNS, setPoses, W, wholeFrame } from './layers.ts'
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
  ): void => {
    p.value = land ? first : there
    const keys = land ? [key(0, first), key(land, there, 'easeOut')] : [key(0, there)]
    if (to) keys.push(...way.slice(1).map((w) => key(land + w.t, r1(there + to * w.far))))
    p.keyframes = keys.length > 1 ? keys : []
  }
  lie(t.x, r1(spot.x + off.x), r1(spot.x), on.x)
  lie(t.y, r1(spot.y + off.y), r1(spot.y), on.y)
  // Size and turn change on the way only.
  lie(t.scale, r4(k * size), r4(k))
  lie(t.rotation, r1(spot.turn + turn * side), r1(spot.turn))
}

/**
 * The papers of a reel: two it is laid on and the card torn up behind the prints. Its colour is
 * one that stands off from most of the photos or comes back in a few of them; which of those is
 * up to the seed. (The one furthest from the photos is blue for nearly every reel there is.)
 */
const papersFor = (
  st: Stage,
  have: readonly PaperSheet[],
  seed: number,
): { on: PaperSheet[]; card: PaperSheet } => {
  const reads = st.shots.flatMap((s) => s.read ?? [])
  const light = reads.reduce((n, r) => n + r.brightness, 0) / (reads.length || 1)
  const hues = reads.flatMap((r) => signature(r) ?? [])
  const apart = (n: PaperSheet): number => {
    const h = hueOf(PAPER_COLOURS[n]).h
    const all = hues.reduce((k, x) => k + x.weight, 0)
    return hues.reduce((k, x) => k + hueGap(h, x.h) * x.weight, 0) / (all || 1)
  }
  /** Some of the photos have this colour, but it is not what most of them are. */
  const echo = (n: PaperSheet): number => {
    const h = hueOf(PAPER_COLOURS[n]).h
    const some = hues.filter((x) => hueGap(h, x.h) < 28).length / (hues.length || 1)
    return some > 0.05 && some < 0.45 ? 1 : 0
  }
  const cards = (['red', 'yellow', 'blue', 'green'] as const)
    .filter((n) => have.includes(n))
    .map((n) => ({ n, score: Math.min(apart(n), 80) / 80 + 0.5 * echo(n) }))
    .toSorted((a, b) => b.score - a.score)
  const fitting = cards.filter((c) => c.score >= cards[0]!.score * 0.6)
  const card = fitting[seed % (fitting.length || 1)]?.n
  // Dark for a night, else brown and a plain one.
  const base: PaperSheet[] = light < 0.33 ? ['black', 'kraft'] : ['kraft', 'grid']
  const wanted = [...base, 'cream', 'black'] as PaperSheet[]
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
/** So often one of the cut-outs comes by on the pages of others. */
const GUEST_MOST = 3

export const collage = (st: Stage, seed = 0, held?: number, take = 0): void => {
  const { shots } = st
  const { assets } = st.run
  const papers = papersOf(assets)
  const pieces = new Map<string, PaperPieces | undefined>()
  const own = (s: Shot): PaperPieces | undefined => {
    if (s.moving) return undefined
    const id = s.clip.assetId
    if (!pieces.has(id)) {
      const p = papers.get(id)
      pieces.set(id, p?.cut && !oneThing(assets[id], p.cut) ? { ...p, cut: undefined } : p)
    }
    return pieces.get(id)
  }
  const stills = shots.filter((s) => !s.moving).length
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
    byHand(c, a, spot, from, rng, st.fps)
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
    const spot = { x: W / 2 + 90 * side, y, w: 1180, turn: 78 * side }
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
    st.once(photos.filter((x) => x.e.index < s.e.index && x.moment !== s.moment).toReversed())

  /** Who came by as a cut-out, how often, and on which page last. */
  const been = new Map<Shot, { times: number; page: number }>()
  let pages = 0
  /** Of these, who may come by on the page of `s`: from the same scene, and not again and again. */
  const guests = (s: Shot, from: readonly Shot[], most: number): Shot[] => {
    const come = from
      .filter((x) => {
        const b = been.get(x)
        return (
          (!b || (b.times < GUEST_MOST && b.page < pages - 1)) &&
          sameScene(assets[x.clip.assetId]?.read, assets[s.clip.assetId]?.read)
        )
      })
      .slice(0, most)
    for (const x of come) been.set(x, { times: (been.get(x)?.times ?? 0) + 1, page: pages })
    return come
  }

  const crowd = held === undefined ? undefined : shots[held + 1]
  /** While the title is up nobody looks over the top, where it is. */
  const titled = st.title ? titleEnd(st) : 0
  let page = seed % 3
  let turn = 0
  let brief = 0
  let paired: boolean = false
  let since: Us = -1e9
  let side = rng.chance(0.5) ? 1 : -1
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
    const sheet = sheets[turn % sheets.length]!
    side = -side
    const mine = own(s)
    const layers: MediaClip[] = []

    if (held !== undefined && s === shots[held]) {
      // Nothing on it, and nothing else on the canvas.
      wholeCanvas(s, 0)
      st.touched.add(s.clip.id)
      since = -1e9
      continue
    }
    const group = s === crowd && mine?.torn ? familiar(s) : []
    if (group.length >= GROUP) {
      layers.push(...gathered(s, mine!.cut ?? mine!.torn!, group))
      for (const x of group) been.set(x, { times: (been.get(x)?.times ?? 0) + 1, page: pages })
      since = -1e9
    } else if (long < BRIEF && s !== shots[0] && s !== last && mine?.torn) {
      // Gone in a moment: one large picture, on paper and on all of the canvas in turn.
      if (brief++ % 2 && upright(s)) {
        wholeCanvas(s, 0)
        st.touched.add(s.clip.id)
        continue
      }
      const w = within(mine.torn, 1060, 1500)
      layers.push(
        ground(s, sheet),
        lay(s, mine.torn, s, { x: W / 2, y: 960, w, turn: 2 * side }, 'above'),
      )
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
      const every = clamp(Math.floor((go - start - 420_000) / all.length), 0, 170_000)
      if (go - start >= 420_000 && all.length > 2) {
        layers.push(ground(s, sheet, start, go), scrap(s, 940, start, go))
        // The one of this shot is the last to be laid, in the middle.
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
          const at = st.frame(start + every * i)
          layers.push(lay(x, a, s, { ...spot, w }, every ? 'above' : 'there', at, go))
        })
        if (mine?.torn) {
          const a = piece(s)
          const at = st.frame(start + every * others.length)
          const spot = { x: W / 2, y: 940, w: within(a, 820, 780), turn: -2 * side }
          layers.push(lay(s, a, s, spot, 'above', at, go))
        }
        if (!s.moving) wholeCanvas(s, go - start)
      }
    } else if (!mine?.torn) {
      // A video plays on by itself, with pieces of the photos around it stuck to its edges.
      layers.push(...edges(s, guests(s, before(s), 2)))
    } else {
      const old = before(s)
      const up = mine.cut && risen(s, mine.cut)
      const turns = mine.cut
        ? (['stand', up ? 'spill' : 'pair', 'spread'] as const)
        : (['spread', 'pair'] as const)
      const next = turns[page++ % turns.length]!
      const over = next === 'spread' && start >= titled ? guests(s, old.filter(known), 2) : []
      // With nobody to look over its edge a wide one lands beside the one before.
      const lone = next === 'spread' && !over.length && !upright(s)
      // Not two of those in a row.
      const beside: boolean = next === 'pair' || (lone && !paired)
      const kind: (typeof turns)[number] = beside
        ? old.length && !paired
          ? 'pair'
          : 'stand'
        : next
      paired = kind === 'pair'
      if (kind === 'stand') stand(s, mine, sheet, layers)
      else if (kind === 'pair') {
        // The one before it is still there, and this one lands beside it.
        const x = old[0]!
        const [a, b] = [own(x)!.torn!, mine.torn]
        const [v, w] = [within(a, 800, 900), within(b, 860, 960)]
        layers.push(
          ground(s, sheet),
          lay(x, a, s, { x: v / 2 + 40, y: 120 + tall(a, v) / 2, w: v, turn: -4 }, 'there'),
          lay(
            s,
            b,
            s,
            { x: W - w / 2 - 30, y: 1780 - tall(b, w) / 2, w, turn: 3 },
            side > 0 ? 'right' : 'below',
          ),
        )
      } else if (kind === 'spill') {
        layers.push(...edges(s, guests(s, old, up ? 1 : 2)), ...(up ? [up] : []))
      } else {
        if (!over.length && start >= titled && upright(s)) {
          // With nobody to look over its edge a tall one has all of the canvas.
          wholeCanvas(s, 0)
          st.touched.add(s.clip.id)
          continue
        }
        layers.push(ground(s, sheet))
        const a = mine.torn
        const w = within(a, 1060, 1240)
        const y = 1000
        // Others look over its upper edge, with their faces above it.
        over.forEach((x, i) => {
          const c = own(x)!.cut!
          const v = within(c, 520, 520)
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
        layers.push(
          lay(s, a, s, { x: W / 2, y, w, turn: -2.2 * side }, side > 0 ? 'right' : 'left'),
        )
      }
    }
    if (layers.length) st.lay(layers, s)
  }

  /** Whether a photo can have all of the canvas and still show what it is of. */
  function upright(s: Shot): boolean {
    return s.h > s.w && (!s.subject || s.subject.w * s.w <= W * 1.05)
  }

  /** The photo on all of the canvas from then on, whoever it is of in the middle, slowly nearer. */
  function wholeCanvas(s: Shot, from: Us): void {
    const b = s.subject
    // Where all of them can be seen they are; else what was found to look at.
    const fx = b && b.w * s.w <= W * 1.1 ? b.x + b.w / 2 : s.fx
    const at = (zoom: number) => filling({ ...s, fx }, FULL, zoom)
    s.clip.motionOrigin = clone(st.run.origin)
    setPoses(s.clip, [
      { t: 0, pose: at(1) },
      ...(from ? [{ t: from, pose: at(1) }] : []),
      { t: s.clip.duration, pose: at(1.07) },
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
    const w = within(a, p.cut ? 1000 : 1060, p.cut ? 1080 : 1240)
    const y = p.cut ? 780 : 950
    layers.push(scrap(s, y + 60, s.e.start, to))
    const first = s === shots[0] ? 'there' : 'above'
    layers.push(lay(s, a, s, { x: W / 2 - 40 * side, y, w, turn: 3 * side }, first, s.e.start, to))
    if (!p.cut) return
    const long = to - s.e.start
    const beat = st.run.beats.find((b) => b >= s.e.start + 300_000) ?? s.e.start + 400_000
    const at =
      long >= SECOND + 200_000 ? st.frame(Math.min(beat, s.e.start + long * 0.5)) : s.e.start
    const size = within(p.cut, 1040, 1180)
    const foot = Math.min(1700, y + tall(a, w) / 2 + 380)
    layers.push(
      lay(
        s,
        p.cut,
        s,
        { x: W / 2 + 50 * side, y: foot - tall(p.cut, size) / 2, w: size, turn: -2.5 * side },
        at === s.e.start ? 'above' : 'below',
        at,
        to,
      ),
    )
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

  /** On a paper of the strongest colour: whom one has seen, all at once, and this one before them. */
  function gathered(s: Shot, cut: Asset, all: Shot[]): MediaClip[] {
    // The arrangement of this take, unless another one shows more of them.
    const ways = [0, 2, 1].map((k) => arranged(cut, all, (take + k) % 3))
    const most = Math.max(...ways.map((x) => x.pieces.length))
    const { mine, way, pieces } = ways.find((x) => x.pieces.length >= Math.min(4, most))!
    const { start, end } = s.e
    const every = st.frame(clamp(((end - start) * 0.34) / (pieces.length + 1), 34_000, 100_000))
    return [
      ground(s, sheetsOf(assets).includes(card) ? card : sheets[0]!),
      ...pieces.map(({ x, at }, i) =>
        lay(
          x,
          own(x)!.cut!,
          s,
          { ...at, turn: (at.x < W / 2 ? -1 : 1) * (4 + rng.next() * 6) },
          'above',
          st.frame(start + every * i),
        ),
      ),
      lay(s, cut, s, mine, way === 2 ? 'above' : 'below', st.frame(start + every * pieces.length)),
    ]
  }

  /** One way to lay a group so that as many as possible can be seen with their faces. */
  function arranged(cut: Asset, all: readonly Shot[], way: number) {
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
        { x: 240, y: 330 },
        { x: 830, y: 390 },
        { x: 220, y: 1600 },
        { x: 860, y: 1560 },
      ],
      [
        { x: 270, y: 1500 },
        { x: 800, y: 1290 },
        { x: 850, y: 1660 },
        { x: 210, y: 1180 },
      ],
    ][way]!.map((q) => ({ ...q, x: side > 0 ? q.x : W - q.x }))
    const w = within(cut, way === 1 ? 900 : 1040, way === 1 ? 900 : 1080)
    const high = tall(cut, w)
    const mine: Spot = {
      x: W / 2,
      y:
        way === 0
          ? Math.max(1320, 1860 - high / 2)
          : way === 1
            ? 970
            : Math.max(620, high / 2 + 90),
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
    return { mine, way, pieces }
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

/** The title is up until the cut after one has read it. */
const titleEnd = (st: Stage): Us => {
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
