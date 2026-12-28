/**
 * Several looks in one reel that feel like one piece. A mix is a row of parts, each with its look:
 * one that lies on a single shot (a contact sheet, a print on a field of colour, a window on a
 * detail) or one that runs through several (bands, a wall, a pile). Between them the pictures fill
 * the frame.
 *
 * What holds it together: every look comes out of a picture that fills the canvas and ends in one,
 * always at a cut and always the same way (`enter`, `leave`), there is one ground colour, and one
 * title in one place. Never more than three looks, and never two next to each other that say the
 * same (`BESIDE`).
 */
import { clone } from '../ops/errors.ts'
import { newId } from '../ids.ts'
import type { MediaClip, Us } from '../schema.ts'
import type { ConceptId } from './concept.ts'
import {
  H,
  isLaid,
  key,
  poseAt,
  PREFIX,
  setPoses,
  W,
  wholeFrame,
  type Pose,
} from './layers.ts'
import {
  bands,
  BIG,
  FORMS,
  FULL,
  land,
  paperOf,
  pile,
  typeOver,
  wall,
  type Shot,
  type Stage,
} from './signatures.ts'

/** A look on one shot, and the idea whose form it is. */
const ON_ONE = {
  sheet: 'chapters',
  sky: 'daylight',
  field: 'colours',
  window: 'closer',
  same: 'match',
  strips: 'pulse',
} as const satisfies Record<string, ConceptId>
type OnOne = keyof typeof ON_ONE
type Running = 'bands' | 'wall' | 'pile'
export type MixLook = OnOne | Running

export interface MixPart {
  look: MixLook
  /** The shots it is on: from this one up to, not with, that one. */
  from: number
  to: number
}

const runs = (look: MixLook): look is Running => !(look in ON_ONE)

/** How long a look takes to come and to go. */
const PASS: Us = 360_000
const passOf = (s: Shot): Us => Math.min(PASS, Math.round(s.clip.duration * 0.45))

/** What lies on a shot when it ends, the lowest first. */
const laidAt = (st: Stage, s: Shot): MediaClip[] =>
  st.p.tracks.flatMap((t) =>
    t.kind === 'overlay'
      ? t.clips.filter(
          (c): c is MediaClip =>
            isLaid(c) &&
            c.type === 'image' &&
            c.start < s.e.end &&
            c.start + c.duration > s.e.end - 40_000 &&
            c.start + c.duration < s.e.end + 40_000,
        )
      : [],
  )

/** The part of the canvas a layer covers at a pose. */
const areaOf = (st: Stage, c: MediaClip, pose: Pose) => {
  const a = st.run.assets[c.assetId]
  const { left, right, top, bottom } = c.crop
  const shape = ((a?.width ?? W) * (1 - left - right)) / ((a?.height ?? H) * (1 - top - bottom))
  const w = Math.min(W, H * shape) * pose.s
  const h = w / shape
  return { x: pose.x - w / 2, y: pose.y - h / 2, w, h }
}

/** A layer of the shot before, going on over the next one from where it was. */
const carried = (st: Stage, c: MediaClip, on: Shot, long: Us): MediaClip => {
  const k = clone(c)
  k.id = newId('c_')
  k.name = `${PREFIX}Passage`
  k.start = on.e.start
  k.duration = long
  setPoses(k, [{ t: 0, pose: poseAt(c, c.duration) }])
  const own = st.of.get(c.id)
  if (own) st.of.set(k.id, own)
  return k
}

/** The page opens on the next picture: what is above goes up, what is below down. */
const open = (st: Stage, before: Shot, on: Shot): void => {
  const to = wholeFrame(on.e.start + passOf(on), st.fps)
  if (on.e.overlap || !st.free(on.e.start, to)) return
  const all = laidAt(st, before).map((c) => ({ c, at: areaOf(st, c, poseAt(c, c.duration)) }))
  // One that is covered by the next one is not seen: it stays behind.
  const seen = all.filter(
    ({ at }, i) =>
      !all
        .slice(i + 1)
        .some((x) => Math.abs(x.at.y - at.y) < 8 && Math.abs(x.at.h - at.h) < 8 && x.at.w >= W),
  )
  const mid = (a: { y: number; h: number }): number => a.y + a.h / 2
  const [up, down] = [seen.filter(({ at }) => mid(at) < 800), seen.filter(({ at }) => mid(at) > 1060)]
  const above = Math.max(0, ...up.map(({ at }) => at.y + at.h))
  const below = Math.max(0, ...down.map(({ at }) => H - at.y))
  st.lay(
    seen.map(({ c, at }) => {
      const k = carried(st, c, on, to - on.e.start)
      const from = poseAt(k, 0)
      const drift = Math.sign(poseAt(c, c.duration).x - poseAt(c, 0).x) || 1
      const way =
        mid(at) < 800
          ? { x: 0, y: -above - 4 }
          : mid(at) > 1060
            ? { x: 0, y: below + 4 }
            : { x: drift * (W + 60), y: 0 }
      setPoses(k, [
        { t: 0, pose: from },
        { t: k.duration, pose: { ...from, x: from.x + way.x, y: from.y + way.y }, easing: 'easeOut' },
      ])
      return k
    }),
  )
}

/** The next picture lands on the pile like the others, and grows until it fills the canvas. */
const grow = (st: Stage, before: Shot, on: Shot): void => {
  const to = wholeFrame(on.e.start + Math.min(PASS + 120_000, on.clip.duration * 0.55), st.fps)
  if (on.moving || on.e.overlap || !st.free(on.e.start, to)) return
  const under = laidAt(st, before).slice(-3)
  if (!under.length) return
  const laid = under.map((c) => carried(st, c, on, to - on.e.start))
  const ground = laidAt(st, before)[0]!.backdrop
  if (ground) laid[0]!.backdrop = ground
  const c = st.layer(on, 'Passage', on.e.start, to)
  st.window(c, on, st.pose(on, to), FULL)
  const full = poseAt(c, 0)
  setPoses(c, [
    { t: 0, pose: { x: W / 2, y: H / 2 + 60, s: 0.6 } },
    { t: c.duration, pose: full, easing: 'easeInOut' },
  ])
  c.transform.rotation.value = 3
  c.transform.rotation.keyframes = [key(0, 3), key(c.duration, 0, 'easeInOut')]
  st.lay([...laid, c])
}

/** The wall comes down over the picture that filled the canvas while the next one comes up. */
const close = (st: Stage, on: Shot, before: Shot): void => {
  if (before.moving) return
  const own = laidAt(st, on).filter((c) => Math.abs(c.start - on.e.start) < 40_000)
  const big = own.at(-1)
  if (!big) return
  const edge = areaOf(st, big, poseAt(big, big.duration)).y
  for (const c of own.slice(0, -1)) {
    const there = poseAt(c, 0)
    if (areaOf(st, c, there).y < edge - 40) {
      const way = Math.sign(poseAt(c, c.duration).x - there.x)
      land(c, on, { ...there, y: there.y - edge - 4 }, { x: way, y: 0 })
    } else if (st.of.get(c.id) === before)
      st.window(c, before, st.pose(before, before.e.end), FULL)
  }
}

/** The first print of a pile fills the canvas on the cut and gets smaller until it lies there. */
const shrink = (st: Stage, on: Shot): void => {
  const top = laidAt(st, on).at(-1)
  if (!top) return
  const t = passOf(on)
  const [there, last] = [poseAt(top, t), poseAt(top, top.duration)]
  const at = areaOf(st, top, there)
  const turn = top.transform.rotation.value
  const full = Math.max(W / at.w, H / at.h) * 1.02
  setPoses(top, [
    { t: 0, pose: { x: W / 2, y: H / 2, s: there.s * full } },
    { t, pose: there, easing: 'easeOut' },
    { t: top.duration, pose: last },
  ])
  top.transform.rotation.keyframes = [key(0, 0), key(t, turn, 'easeOut')]
}

/** Lays the looks of a mix over the reel. False when there is nothing to lay. */
export function mixed(st: Stage, parts: readonly MixPart[]): boolean {
  const { shots } = st
  if (parts.some((x) => x.look === 'pile' || x.look === 'field')) st.ground = paperOf(st)
  const own = (part: MixPart): boolean => part.from === 0 && !runs(part.look)
  const lay = (part: MixPart): void => {
    const [on, before, after] = [shots[part.from], shots[part.from - 1], shots[part.to]]
    if (!on) return
    if (!runs(part.look)) {
      st.only = on
      FORMS[ON_ONE[part.look]](st, on === shots[0] || on === shots.at(-1) ? [] : [on])
      st.only = undefined
      return
    }
    // Bands and piles leave the last of the shots they get alone; bands begin on the first one.
    if (part.look === 'bands') bands(st, shots.slice(part.from - 1, part.to + 1))
    else if (part.look === 'pile') pile(st, shots.slice(part.from, part.to + 1))
    else wall(st, shots.slice(part.from, part.to))
    if (part.look === 'wall' && before) close(st, on, before)
    if (part.look === 'pile' && before) shrink(st, on)
    if (!after || parts.some((x) => x.from === part.to)) return
    if (part.look === 'pile') grow(st, shots[part.to - 1]!, after)
    else open(st, shots[part.to - 1]!, after)
  }
  // The opening may set the title in its own way; else it stands over what follows.
  parts.filter(own).forEach(lay)
  const untold = st.untold
  if (untold) st.takeTitle()
  parts.filter((x) => !own(x)).forEach(lay)
  if (untold) typeOver(st, BIG.mix)
  return st.touched.size > 0
}
