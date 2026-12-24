/**
 * Main-track transitions.
 *
 * Most types map onto an FFmpeg `xfade` transition (threaded, no expressions). The others are a
 * cut or a slide plus filters that run only inside the overlap (`enable`), so they cost nothing
 * for the rest of the reel; xfade's `custom` expressions are ~100× slower. The curves live in
 * ../transitionparams.ts, which the browser preview uses too:
 * - whip      eased slide with a blur along its way (left, right, up or down);
 * - flash     cut under a short exposure lift, never a white frame;
 * - fadewhite crossfade through a soft white veil;
 * - glitch    cut with displaced blocks and a colour fringe;
 * - spin      cut inside a small, fast turn;
 * - zoomin    push in, cut, settle.
 */
import type { TransitionType } from '../schema.ts'
import { exposureEq } from '../effectparams.ts'
import {
  FLASH_CUT,
  GLITCH_FRINGE,
  GLITCH_SWAPS,
  glitchStep,
  glitchSwapPx,
  SPIN_ANGLE,
  WHITE_DIP,
  WHIPS,
  whipBlur,
  type WhipTransition,
  ZOOM_CUT,
} from '../transitionparams.ts'
import { sampledCommands, sendcmdFilter } from './cmd.ts'
import { num } from './expr.ts'
import { filter } from './escape.ts'
import { perspectiveFilter, rotateZoomInverse } from './geometry.ts'
import type { Graph } from './graph.ts'

type BuiltinTransition = Exclude<
  TransitionType,
  WhipTransition | 'flash' | 'glitch' | 'spin' | 'zoomin'
>

/** TransitionType → xfade transition name . */
export const XFADE_TRANSITIONS: Readonly<Record<BuiltinTransition, string>> = {
  fade: 'fade',
  fadeblack: 'fadeblack',
  // plus a soft white veil (xfade's own holds a white frame)
  fadewhite: 'fade',
  // xfade's own dissolve swaps random pixels, which reads as noise: use a film dissolve.
  dissolve: 'fade',
  wipeleft: 'wipeleft',
  wiperight: 'wiperight',
  wipeup: 'wipeup',
  wipedown: 'wipedown',
  slideleft: 'slideleft',
  slideright: 'slideright',
  slideup: 'slideup',
  slidedown: 'slidedown',
  smoothleft: 'smoothleft',
  smoothright: 'smoothright',
  smoothup: 'smoothup',
  smoothdown: 'smoothdown',
  circleopen: 'circleopen',
  circleclose: 'circleclose',
  pixelize: 'pixelize',
  radial: 'radial',
  hblur: 'hblur',
  squeezeh: 'squeezeh',
  squeezev: 'squeezev',
}

type CutTransition = 'flash' | 'glitch' | 'spin' | 'zoomin'

const isWhip = (t: TransitionType): t is WhipTransition => t in WHIPS

const isCut = (t: TransitionType): t is CutTransition =>
  t === 'flash' || t === 'glitch' || t === 'spin' || t === 'zoomin'

/**
 * Join the accumulated stream `a` and the incoming clip `b` with a transition of `frames`
 * frames starting at frame `offset` of `a`, on a w×h canvas at `fps`. `alpha` = the streams
 * carry transparency (the subject pass). Returns the joined stream.
 */
export function joinTransition(
  g: Graph,
  a: string,
  b: string,
  type: TransitionType,
  o: { offset: number; frames: number; w: number; h: number; fps: number; alpha?: boolean },
): string {
  const { offset, frames, fps, w, h } = o
  const t0 = offset / fps
  const d = frames / fps
  const enable = `between(t,${num(t0)},${num(t0 + d)})`
  /** Forward progress at stream time `t`. */
  const p = `clip((t-${num(t0)})/${num(d)},0,1)`
  const xfade = (transition: string): string =>
    filter('xfade', { transition, duration: num(d), offset: num(t0) })

  if (isWhip(type)) {
    const { slide, vertical } = WHIPS[type]
    const side = vertical ? h : w
    // Easing: the outgoing frames' timestamps follow the eased progress, so xfade slides by
    // it. The timestamps are rebuilt from the frame count afterwards.
    const tb = 1000 * fps
    const q = `((N-${offset})/${frames})`
    const ease = `if(lt(${q},0.5),4*pow(${q},3),1-pow(2-2*${q},3)/2)`
    const warped = g.chain(a, [
      `settb=1/${tb}`,
      `setpts='if(lt(N,${offset}),N*1000,round(1000*(${offset}+${frames}*${ease})))'`,
    ])
    const id = `gblur@${g.label('tr')}`
    const cmds = sampledCommands({
      target: id,
      command: vertical ? 'sigmaV' : 'sigma',
      signal: {
        constant: undefined,
        expr: () => '0',
        at: (us) => Math.max(0.01, side * whipBlur(Math.min(1, us / (d * 1e6)))),
      },
      fromUs: 0,
      toUs: d * 1e6,
      fps,
      offsetUs: t0 * 1e6,
      format: (v) => num(v, 2),
    })
    return g.add(
      [warped, g.chain(b, [`settb=1/${tb}`])],
      [
        xfade(slide),
        `settb=1/${fps}`,
        'setpts=N',
        sendcmdFilter(cmds),
        filter(id, { sigma: 0.01, sigmaV: 0.01, steps: 2, enable }),
      ],
    )[0]!
  }

  if (!isCut(type)) {
    const out = g.add([a, b], [xfade(XFADE_TRANSITIONS[type])])[0]!
    if (type !== 'fadewhite') return out
    const k = `(${num(WHITE_DIP)}*pow(sin(PI*${p}),2))`
    return exposure(g, out, `(1-${k})`, k, enable, o.alpha)
  }

  // A cut on the middle frame: the incoming clip loses the frames it would have shown under
  // the outgoing one, and a one-frame xfade joins them.
  const last = Math.max(0, Math.ceil(frames / 2) - 1)
  const incoming = last > 0 ? g.chain(b, [`trim=start_frame=${last}`, 'setpts=PTS-STARTPTS']) : b
  const cut = g.add(
    [a, incoming],
    [
      filter('xfade', {
        transition: 'fade',
        duration: num(1 / fps),
        offset: num((offset + last) / fps),
      }),
    ],
  )[0]!
  switch (type) {
    case 'flash': {
      const k = `pow(1-abs(2*${p}-1),2)`
      return exposure(
        g,
        cut,
        `(1+${num(FLASH_CUT.gain)}*${k})`,
        `${num(FLASH_CUT.lift)}*${k}`,
        enable,
        o.alpha,
      )
    }
    case 'glitch':
      return glitch(g, cut, o)
    case 'zoomin':
    case 'spin': {
      // perspective counts frames from 1
      const q = `clip((in-1-${offset})/${frames},0,1)`
      const first = `lt(${q},0.5)`
      const e = `pow(if(${first},2*${q},2-2*${q}),3)`
      const theta = type === 'spin' ? `(${num(SPIN_ANGLE)}*${e}*if(${first},1,-1))` : undefined
      const z = theta
        ? `(cos(${theta})+${num(Math.max(w, h) / Math.min(w, h))}*abs(sin(${theta})))`
        : `(1+if(${first},${num(ZOOM_CUT.out)},${num(ZOOM_CUT.in)})*${e})`
      const cx = num(w / 2)
      const cy = num(h / 2)
      return g.chain(cut, [
        perspectiveFilter(
          w,
          h,
          rotateZoomInverse({ ocx: cx, ocy: cy, scx: cx, scy: cy, z, theta }),
          { enable },
        ),
      ])
    }
  }
}

/** RGB × gain + lift inside the window; `eq` has no alpha, so that is carried around it. */
function exposure(
  g: Graph,
  label: string,
  gain: string,
  lift: string,
  enable: string,
  alpha = false,
): string {
  const eq = filter('eq', { ...exposureEq(gain, lift), enable })
  if (!alpha) return g.chain(label, [eq])
  const [colour, src] = g.pair(label)
  return g.add(
    [g.chain(colour, ['format=yuv420p', eq]), g.chain(src, ['alphaextract'])],
    ['alphamerge'],
  )[0]!
}

/** Blocks of the picture trade places in held steps, with a colour fringe. */
function glitch(
  g: Graph,
  label: string,
  o: { offset: number; frames: number; w: number; h: number; fps: number },
): string {
  const { offset, frames, w, h, fps } = o
  // The first frame of the overlap is still the outgoing clip as it was.
  const enable = `between(t,${num((offset + 0.5) / fps)},${num((offset + frames - 0.5) / fps)})`
  /** Value per step, as an expression of the stream time. */
  const byStep = (values: readonly number[]): string => {
    let expr = num(values.at(-1)!)
    for (let s = values.length - 2; s >= 0; s--) {
      let end = 0
      while (end < frames && glitchStep(end / frames) <= s) end++
      expr = `if(lt(t,${num((offset + end - 0.5) / fps)}),${num(values[s]!)},${expr})`
    }
    return expr
  }
  const swap = (i: 0 | 1): string => {
    const rects = GLITCH_SWAPS.map((_, step) => glitchSwapPx(step, i, w, h))
    const at = (k: number): string => byStep(rects.map((r) => r[k]!))
    return filter('swaprect', {
      w: at(4),
      h: at(5),
      x1: at(0),
      y1: at(1),
      x2: at(2),
      y2: at(3),
      enable,
    })
  }
  const id = `chromashift@${g.label('tr')}`
  // One chroma step is two luma pixels.
  const px = (p: number): number => Math.max(1, Math.round((GLITCH_FRINGE[glitchStep(p)]! * w) / 2))
  const commands = (command: string, sign: number) =>
    sampledCommands({
      target: id,
      command,
      signal: {
        constant: undefined,
        expr: () => '0',
        at: (us) => sign * px(((us / 1e6) * fps) / frames),
      },
      fromUs: 0,
      toUs: (frames * 1e6) / fps,
      fps,
      offsetUs: (offset * 1e6) / fps,
      format: (v) => String(v),
    })
  return g.chain(label, [
    swap(0),
    swap(1),
    sendcmdFilter([...commands('cbh', -1), ...commands('crh', 1)]),
    filter(id, {
      cbh: -px(0),
      crh: px(0),
      enable,
    }),
  ])
}
