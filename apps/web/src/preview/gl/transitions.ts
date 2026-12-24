/**
 * Main-track transitions.
 *
 * The standard types are ports of FFmpeg's `xfade` filter (libavfilter/vf_xfade.c) so the
 * preview matches the export pixel-for-pixel up to sampling. Conventions copied from xfade:
 * - `progress` runs 1 → 0 across the transition (1 = only A, the outgoing clip).
 * - Pixel coordinates are integer (x, y) with y down; w, h are the frame size in px.
 * - `mix(a, b, m) = a·m + b·(1 − m)` (note: the REVERSE of GLSL's mix).
 * - `smoothstep` is the clamped Hermite (identical to GLSL's for edge0 < edge1).
 *
 * whip, flash, fadewhite, glitch, spin and zoomin are ours: their curves come from core's
 * transitionparams.ts, which the render compiler uses too.
 *
 * `transitionRef` is the CPU reference used by tests (checked against real FFmpeg output);
 * {@link TRANSITION_GLSL} mirrors it line by line for the GPU.
 */
import {
  easeInOutCubic,
  FLASH_CUT,
  flashCutLevel,
  GLITCH_FRINGE,
  GLITCH_SWAPS,
  glitchStep,
  glitchSwapPx,
  SPIN_ANGLE,
  spinCut,
  TransitionType,
  WHIP_BLUR,
  WHIPS,
  whipBlur,
  type WhipTransition,
  WHITE_DIP,
  whiteDip,
  ZOOM_CUT,
  zoomCut,
} from '@reelforge/core'

/** Stable integer id per transition type (shader uniform). */
export const TRANSITION_ID: Readonly<Record<TransitionType, number>> = Object.fromEntries(
  TransitionType.options.map((t, i) => [t, i]),
) as Record<TransitionType, number>

/** Plane sampler: value of input A or B at integer pixel (x, y), channel c (0..2). */
export interface TransitionInputs {
  w: number
  h: number
  a: (x: number, y: number, c: number) => number
  b: (x: number, y: number, c: number) => number
  /** Full-scale value (255 for 8-bit, 1 for normalised floats). */
  max: number
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}
const ffmix = (a: number, b: number, m: number): number => a * m + b * (1 - m)
const f32 = Math.fround

/** Number of taps of the whip blur and the hblur approximation on the GPU. */
export const WHIP_TAPS = 21
export const HBLUR_TAPS = 32

/**
 * CPU reference of one output sample of transition `type` at pixel (x, y), channel c, with
 * xfade `progress` (1 → 0). Returns an unclamped value in the inputs' scale.
 */
export function transitionRef(
  type: TransitionType,
  I: TransitionInputs,
  x: number,
  y: number,
  c: number,
  progress: number,
): number {
  const { w, h } = I
  const A = (xx: number, yy: number): number => I.a(xx, yy, c)
  const B = (xx: number, yy: number): number => I.b(xx, yy, c)
  switch (type) {
    case 'fade':
    case 'dissolve':
      return ffmix(A(x, y), B(x, y), progress)
    case 'fadewhite': {
      const k = whiteDip(1 - progress)
      return ffmix(A(x, y), B(x, y), progress) * (1 - k) + I.max * k
    }
    case 'fadeblack': {
      const bg = 0
      const phase = 0.2
      return ffmix(
        ffmix(A(x, y), bg, smoothstep(1 - phase, 1, progress)),
        ffmix(bg, B(x, y), smoothstep(phase, 1, progress)),
        progress,
      )
    }
    case 'wipeleft': {
      const z = Math.trunc(progress * w)
      return x > z ? B(x, y) : A(x, y)
    }
    case 'wiperight': {
      const z = Math.trunc(w * (1 - progress))
      return x > z ? A(x, y) : B(x, y)
    }
    case 'wipeup': {
      const z = Math.trunc(progress * h)
      return y > z ? B(x, y) : A(x, y)
    }
    case 'wipedown': {
      const z = Math.trunc(h * (1 - progress))
      return y > z ? A(x, y) : B(x, y)
    }
    case 'slideleft':
    case 'slideright': {
      const z = Math.trunc(type === 'slideleft' ? -progress * w : progress * w)
      const zx = z + x
      const zz = (zx % w) + (zx < 0 ? w : 0)
      return zx >= 0 && zx < w ? B(zz, y) : A(zz, y)
    }
    case 'slideup':
    case 'slidedown': {
      const z = Math.trunc(type === 'slideup' ? -progress * h : progress * h)
      const zy = z + y
      const zz = (zy % h) + (zy < 0 ? h : 0)
      return zy >= 0 && zy < h ? B(x, zz) : A(x, zz)
    }
    case 'smoothleft':
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, 1 + x / w - progress * 2))
    case 'smoothright':
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, 1 + (w - 1 - x) / w - progress * 2))
    case 'smoothup':
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, 1 + y / h - progress * 2))
    case 'smoothdown':
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, 1 + (h - 1 - y) / h - progress * 2))
    case 'circleopen':
    case 'circleclose': {
      const cx = Math.trunc(w / 2)
      const cy = Math.trunc(h / 2)
      const z = Math.hypot(cx, cy)
      const d = Math.hypot(x - cx, y - cy) / z
      if (type === 'circleopen') {
        const p = (progress - 0.5) * 3
        return ffmix(A(x, y), B(x, y), smoothstep(0, 1, d + p))
      }
      const p = (1 - progress - 0.5) * 3
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, d + p))
    }
    case 'radial': {
      const s = Math.atan2(x - w / 2, y - h / 2) - (progress - 0.5) * (Math.PI * 2.5)
      return ffmix(B(x, y), A(x, y), smoothstep(0, 1, s))
    }
    case 'zoomin': {
      const p = 1 - progress
      return warpRef(I, x, y, c, p, 0, zoomCut(p))
    }
    case 'pixelize': {
      // block edges land exactly on integer pixels, so float32 rounding decides which side
      // a pixel falls on: emulate the C float math step by step (the GPU is float32 too)
      const pf = f32(progress)
      const d = Math.min(pf, f32(1 - pf))
      const dist = f32(Math.ceil(f32(d * 50)) / 50)
      const sq = f32(f32(f32(2 * dist) * Math.min(w, h)) / 20)
      const block = (v: number, max: number): number =>
        Math.trunc(Math.min(f32(f32(Math.floor(f32(v / sq)) + 0.5) * sq), max))
      const sx = dist > 0 ? block(x, w - 1) : x
      const sy = dist > 0 ? block(y, h - 1) : y
      return ffmix(A(sx, sy), B(sx, sy), progress)
    }
    case 'hblur': {
      // xfade: forward-looking running box of `size` px, shrinking at the right edge
      const prog = progress <= 0.5 ? progress * 2 : (1 - progress) * 2
      const size = Math.trunc(1 + (w / 2) * prog)
      let s0 = 0
      let s1 = 0
      let n = 0
      for (let k = x; k < Math.min(w, x + size); k++) {
        s0 += A(k, y)
        s1 += B(k, y)
        n++
      }
      return ffmix(s0 / n, s1 / n, progress)
    }
    case 'squeezeh': {
      const z = 0.5 + (y / h - 0.5) / progress
      if (z < 0 || z > 1) return B(x, y)
      return A(x, Math.round(z * (h - 1)))
    }
    case 'squeezev': {
      const z = 0.5 + (x / w - 0.5) / progress
      if (z < 0 || z > 1) return B(x, y)
      return A(Math.round(z * (w - 1)), y)
    }
    case 'whip':
    case 'whipright':
    case 'whipup':
    case 'whipdown':
      return whipRef(type, I, x, y, c, 1 - progress)
    case 'flash': {
      const p = 1 - progress
      const k = flashCutLevel(p)
      const base = p < 0.5 ? A(x, y) : B(x, y)
      return base * (1 + FLASH_CUT.gain * k) + I.max * FLASH_CUT.lift * k
    }
    case 'glitch':
      return glitchRef(I, x, y, c, 1 - progress)
    case 'spin': {
      const p = 1 - progress
      const { theta, zoom } = spinCut(p, w, h)
      return warpRef(I, x, y, c, p, theta, zoom)
    }
  }
}

const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** Sample the virtual strip [A | B] at position `s` of a side of `n` px. */
const strip = (
  n: number,
  s: number,
  a: (k: number) => number,
  b: (k: number) => number,
): number => {
  const k = Math.floor(s)
  return k < n ? a(clampi(k, 0, n - 1)) : b(clampi(k - n, 0, n - 1))
}

/** Offset in sigmas of whip blur tap `k`, spread over ±2 sigma. */
const whipTap = (k: number): number => (k / (WHIP_TAPS - 1) - 0.5) * 4

/** whip: A slides out while B follows, eased, with a Gaussian blur along the way. */
function whipRef(
  type: WhipTransition,
  I: TransitionInputs,
  x: number,
  y: number,
  c: number,
  p: number,
): number {
  const { slide, vertical } = WHIPS[type]
  const n = vertical ? I.h : I.w
  // Measured from the side the picture leaves through, so one strip serves all four ways.
  const back = slide === 'slideright' || slide === 'slidedown'
  const from = (S: typeof I.a) => (k: number) => {
    const q = back ? n - 1 - k : k
    return vertical ? S(x, q, c) : S(q, y, c)
  }
  const [a, b] = [from(I.a), from(I.b)]
  const pos = vertical ? y : x
  const at = back ? n - 1 - pos : pos
  const shift = n - Math.floor((1 - easeInOutCubic(p)) * n + 1e-3) // whole px, as the slides
  const sigma = whipBlur(p) * n
  let sum = 0
  let total = 0
  for (let k = 0; k < WHIP_TAPS; k++) {
    const g = Math.exp(-0.5 * whipTap(k) ** 2)
    sum += g * strip(n, at + shift + Math.round(whipTap(k) * sigma), a, b)
    total += g
  }
  return sum / total
}

/**
 * glitch: cut half-way while blocks trade places in a few held steps, with a colour fringe
 * (Cr right, Cb left, luma in place).
 */
function glitchRef(I: TransitionInputs, x: number, y: number, c: number, p: number): number {
  if (p <= 0) return I.a(x, y, c)
  if (p >= 1) return I.b(x, y, c)
  const S = p < 0.5 ? I.a : I.b
  const step = glitchStep(p)
  const swaps = [glitchSwapPx(step, 1, I.w, I.h), glitchSwapPx(step, 0, I.w, I.h)]
  const at = (xx: number): [number, number, number] => {
    let xs = clampi(xx, 0, I.w - 1)
    let ys = y
    for (const [x1, y1, x2, y2, bw, bh] of swaps) {
      if (xs >= x1 && xs < x1 + bw && ys >= y1 && ys < y1 + bh) {
        xs += x2 - x1
        ys += y2 - y1
      } else if (xs >= x2 && xs < x2 + bw && ys >= y2 && ys < y2 + bh) {
        xs += x1 - x2
        ys += y1 - y2
      }
    }
    return [S(xs, ys, 0), S(xs, ys, 1), S(xs, ys, 2)]
  }
  const luma = (v: readonly number[]): number => 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!
  const fringe = 2 * Math.max(1, Math.round((GLITCH_FRINGE[step]! * I.w) / 2))
  const mid = luma(at(x))
  const cr = at(x - fringe)
  const cb = at(x + fringe)
  const r = mid + cr[0] - luma(cr)
  const b = mid + cb[2] - luma(cb)
  return c === 0 ? r : c === 2 ? b : (mid - 0.2126 * r - 0.0722 * b) / 0.7152
}

/**
 * spin and zoomin: cut half-way inside a turn by `theta` and a zoom by `z` about the centre,
 * sampled bilinearly like FFmpeg's `perspective`.
 */
function warpRef(
  I: TransitionInputs,
  x: number,
  y: number,
  c: number,
  p: number,
  theta: number,
  z: number,
): number {
  const S = p < 0.5 ? I.a : I.b
  const dx = (x - I.w / 2) / z
  const dy = (y - I.h / 2) / z
  const sx = I.w / 2 + Math.cos(theta) * dx + Math.sin(theta) * dy
  const sy = I.h / 2 + Math.cos(theta) * dy - Math.sin(theta) * dx
  const x0 = Math.floor(sx)
  const y0 = Math.floor(sy)
  const at = (xx: number, yy: number): number =>
    S(clampi(xx, 0, I.w - 1), clampi(yy, 0, I.h - 1), c)
  const lerp = (a: number, b: number, m: number): number => a + (b - a) * m
  return lerp(
    lerp(at(x0, y0), at(x0 + 1, y0), sx - x0),
    lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), sx - x0),
    sy - y0,
  )
}

/**
 * CPU twin of the GPU hblur, which approximates xfade's exact running box (up to w/2 taps)
 * with {@link HBLUR_TAPS} evenly spaced taps over the same window.
 */
export function hblurApprox(
  I: TransitionInputs,
  x: number,
  y: number,
  c: number,
  progress: number,
): number {
  const prog = progress <= 0.5 ? progress * 2 : (1 - progress) * 2
  const size = Math.trunc(1 + (I.w / 2) * prog)
  const end = Math.min(I.w, x + size)
  const n = Math.min(HBLUR_TAPS, end - x)
  let s0 = 0
  let s1 = 0
  for (let k = 0; k < n; k++) {
    const xs = Math.floor(x + ((k + 0.5) * (end - x)) / n)
    s0 += I.a(xs, y, c)
    s1 += I.b(xs, y, c)
  }
  return ffmix(s0 / n, s1 / n, progress)
}

/** A float literal. */
const glf = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v))

/**
 * GLSL ES 3.00 fragment shader body. Inputs A/B are full-frame textures of size uSize in
 * which row 0 is the BOTTOM of the picture (FBO convention); pixel (x, y) here is y-down like
 * xfade. Values are normalised (max = 1).
 */
export const TRANSITION_GLSL = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uA;
uniform sampler2D uB;
uniform int uType;
uniform float uProgress;
uniform vec2 uSize;
out vec4 outColor;

const float PI = 3.141592653589793;

vec4 tA(float x, float y) {
  ivec2 s = ivec2(uSize);
  ivec2 q = clamp(ivec2(int(x), int(y)), ivec2(0), s - 1);
  return texelFetch(uA, ivec2(q.x, s.y - 1 - q.y), 0);
}
vec4 tB(float x, float y) {
  ivec2 s = ivec2(uSize);
  ivec2 q = clamp(ivec2(int(x), int(y)), ivec2(0), s - 1);
  return texelFetch(uB, ivec2(q.x, s.y - 1 - q.y), 0);
}
vec4 ffmix(vec4 a, vec4 b, float m) { return a * m + b * (1.0 - m); }
float easeInOutCubic(float p) {
  return p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(-2.0 * p + 2.0, 3.0) / 2.0;
}
// position s along the strip [A | B], measured from the side the picture leaves through
vec4 strip(float s, vec2 at, bool vertical, bool back) {
  float n = vertical ? uSize.y : uSize.x;
  float k = floor(s);
  bool first = k < n;
  k = clamp(first ? k : k - n, 0.0, n - 1.0);
  if (back) k = n - 1.0 - k;
  vec2 q = vertical ? vec2(at.x, k) : vec2(k, at.y);
  return first ? tA(q.x, q.y) : tB(q.x, q.y);
}

float cutEase(float p) { return pow(p < 0.5 ? 2.0 * p : 2.0 - 2.0 * p, 3.0); }
vec4 tS(float x, float y, float p) { return p < 0.5 ? tA(x, y) : tB(x, y); }
// turn by th and zoom by z about the centre, sampled bilinearly
vec4 warp(float x, float y, float p, float th, float z) {
  vec2 c = uSize / 2.0;
  vec2 d = (vec2(x, y) - c) / z;
  vec2 s = c + vec2(cos(th) * d.x + sin(th) * d.y, cos(th) * d.y - sin(th) * d.x);
  vec2 q = floor(s);
  vec2 f = s - q;
  return mix(
    mix(tS(q.x, q.y, p), tS(q.x + 1.0, q.y, p), f.x),
    mix(tS(q.x, q.y + 1.0, p), tS(q.x + 1.0, q.y + 1.0, p), f.x), f.y);
}
float even(float v) { return floor(v / 2.0 + 0.5) * 2.0; }
const float SWAPS[${GLITCH_SWAPS.length * 12}] = float[](${GLITCH_SWAPS.flat(2).map(glf).join(', ')});
const float FRINGE[${GLITCH_FRINGE.length}] = float[](${GLITCH_FRINGE.map(glf).join(', ')});
vec2 swapped(vec2 q, int k) {
  vec2 size = max(vec2(2.0), vec2(even(SWAPS[k + 4] * uSize.x), even(SWAPS[k + 5] * uSize.y)));
  vec2 p1 = min(uSize - size, vec2(even(SWAPS[k] * uSize.x), even(SWAPS[k + 1] * uSize.y)));
  vec2 p2 = min(uSize - size, vec2(even(SWAPS[k + 2] * uSize.x), even(SWAPS[k + 3] * uSize.y)));
  if (all(greaterThanEqual(q, p1)) && all(lessThan(q, p1 + size))) return q + p2 - p1;
  if (all(greaterThanEqual(q, p2)) && all(lessThan(q, p2 + size))) return q + p1 - p2;
  return q;
}
vec3 torn(float x, float y, float p, int step) {
  vec2 q = vec2(clamp(x, 0.0, uSize.x - 1.0), y);
  q = swapped(swapped(q, step * 12 + 6), step * 12);
  return tS(q.x, q.y, p).rgb;
}

void main() {
  float w = uSize.x;
  float h = uSize.y;
  float x = floor(gl_FragCoord.x);
  float y = h - 1.0 - floor(gl_FragCoord.y);
  float P = uProgress;
  vec4 a = tA(x, y);
  vec4 b = tB(x, y);
  vec4 o = a;
  switch (uType) {
    case ${TRANSITION_ID.fade}:
    case ${TRANSITION_ID.dissolve}: o = ffmix(a, b, P); break;
    case ${TRANSITION_ID.fadewhite}: {
      float k = ${glf(WHITE_DIP)} * pow(sin(PI * (1.0 - P)), 2.0);
      o = ffmix(a, b, P) * (1.0 - k) + k;
      break;
    }
    case ${TRANSITION_ID.fadeblack}: {
      vec4 bg = vec4(0.0, 0.0, 0.0, 1.0);
      o = ffmix(ffmix(a, bg, smoothstep(0.8, 1.0, P)), ffmix(bg, b, smoothstep(0.2, 1.0, P)), P);
      break;
    }
    case ${TRANSITION_ID.wipeleft}: o = x > floor(P * w) ? b : a; break;
    case ${TRANSITION_ID.wiperight}: o = x > floor(w * (1.0 - P)) ? a : b; break;
    case ${TRANSITION_ID.wipeup}: o = y > floor(P * h) ? b : a; break;
    case ${TRANSITION_ID.wipedown}: o = y > floor(h * (1.0 - P)) ? a : b; break;
    case ${TRANSITION_ID.slideleft}:
    case ${TRANSITION_ID.slideright}: {
      float z = trunc(uType == ${TRANSITION_ID.slideleft} ? -P * w : P * w);
      float zx = z + x;
      float zz = zx - w * trunc(zx / w) + (zx < 0.0 ? w : 0.0);
      o = (zx >= 0.0 && zx < w) ? tB(zz, y) : tA(zz, y);
      break;
    }
    case ${TRANSITION_ID.slideup}:
    case ${TRANSITION_ID.slidedown}: {
      float z = trunc(uType == ${TRANSITION_ID.slideup} ? -P * h : P * h);
      float zy = z + y;
      float zz = zy - h * trunc(zy / h) + (zy < 0.0 ? h : 0.0);
      o = (zy >= 0.0 && zy < h) ? tB(x, zz) : tA(x, zz);
      break;
    }
    case ${TRANSITION_ID.smoothleft}: o = ffmix(b, a, smoothstep(0.0, 1.0, 1.0 + x / w - P * 2.0)); break;
    case ${TRANSITION_ID.smoothright}: o = ffmix(b, a, smoothstep(0.0, 1.0, 1.0 + (w - 1.0 - x) / w - P * 2.0)); break;
    case ${TRANSITION_ID.smoothup}: o = ffmix(b, a, smoothstep(0.0, 1.0, 1.0 + y / h - P * 2.0)); break;
    case ${TRANSITION_ID.smoothdown}: o = ffmix(b, a, smoothstep(0.0, 1.0, 1.0 + (h - 1.0 - y) / h - P * 2.0)); break;
    case ${TRANSITION_ID.circleopen}:
    case ${TRANSITION_ID.circleclose}: {
      vec2 c = floor(uSize / 2.0);
      float d = length(vec2(x, y) - c) / length(c);
      o = uType == ${TRANSITION_ID.circleopen}
        ? ffmix(a, b, smoothstep(0.0, 1.0, d + (P - 0.5) * 3.0))
        : ffmix(b, a, smoothstep(0.0, 1.0, d + (0.5 - P) * 3.0));
      break;
    }
    case ${TRANSITION_ID.radial}: {
      float s = atan(x - w / 2.0, y - h / 2.0) - (P - 0.5) * (PI * 2.5);
      o = ffmix(b, a, smoothstep(0.0, 1.0, s));
      break;
    }
    case ${TRANSITION_ID.zoomin}: {
      float p = 1.0 - P;
      o = warp(x, y, p, 0.0, 1.0 + (p < 0.5 ? ${glf(ZOOM_CUT.out)} : ${glf(ZOOM_CUT.in)}) * cutEase(p));
      break;
    }
    case ${TRANSITION_ID.pixelize}: {
      float dist = ceil(min(P, 1.0 - P) * 50.0) / 50.0;
      float sq = 2.0 * dist * min(w, h) / 20.0;
      float sx = dist > 0.0 ? trunc(min((floor(x / sq) + 0.5) * sq, w - 1.0)) : x;
      float sy = dist > 0.0 ? trunc(min((floor(y / sq) + 0.5) * sq, h - 1.0)) : y;
      o = ffmix(tA(sx, sy), tB(sx, sy), P);
      break;
    }
    case ${TRANSITION_ID.hblur}: {
      float prog = P <= 0.5 ? P * 2.0 : (1.0 - P) * 2.0;
      float size = trunc(1.0 + (w / 2.0) * prog);
      float e = min(w, x + size);
      float n = min(${HBLUR_TAPS}.0, e - x);
      vec4 s0 = vec4(0.0);
      vec4 s1 = vec4(0.0);
      for (int k = 0; k < ${HBLUR_TAPS}; k++) {
        if (float(k) >= n) break;
        float xs = floor(x + (float(k) + 0.5) * (e - x) / n);
        s0 += tA(xs, y);
        s1 += tB(xs, y);
      }
      o = ffmix(s0 / n, s1 / n, P);
      break;
    }
    case ${TRANSITION_ID.squeezeh}: {
      float z = 0.5 + (y / h - 0.5) / P;
      o = (z < 0.0 || z > 1.0) ? b : tA(x, floor(z * (h - 1.0) + 0.5));
      break;
    }
    case ${TRANSITION_ID.squeezev}: {
      float z = 0.5 + (x / w - 0.5) / P;
      o = (z < 0.0 || z > 1.0) ? b : tA(floor(z * (w - 1.0) + 0.5), y);
      break;
    }
    case ${TRANSITION_ID.whip}:
    case ${TRANSITION_ID.whipright}:
    case ${TRANSITION_ID.whipup}:
    case ${TRANSITION_ID.whipdown}: {
      float p = 1.0 - P;
      bool vertical = uType == ${TRANSITION_ID.whipup} || uType == ${TRANSITION_ID.whipdown};
      bool back = uType == ${TRANSITION_ID.whipright} || uType == ${TRANSITION_ID.whipdown};
      float n = vertical ? h : w;
      float pos = vertical ? y : x;
      if (back) pos = n - 1.0 - pos;
      float shift = n - floor((1.0 - easeInOutCubic(p)) * n + 1e-3);
      float sigma = ${glf(WHIP_BLUR)} * pow(sin(PI * p), 2.0) * n;
      vec4 s = vec4(0.0);
      float total = 0.0;
      for (int k = 0; k < ${WHIP_TAPS}; k++) {
        float d = (float(k) / ${WHIP_TAPS - 1}.0 - 0.5) * 4.0;
        float g = exp(-0.5 * d * d);
        s += g * strip(pos + shift + floor(d * sigma + 0.5), vec2(x, y), vertical, back);
        total += g;
      }
      o = s / total;
      break;
    }
    case ${TRANSITION_ID.flash}: {
      float p = 1.0 - P;
      float k = pow(1.0 - abs(2.0 * p - 1.0), 2.0);
      o = (p < 0.5 ? a : b) * (1.0 + ${glf(FLASH_CUT.gain)} * k) + ${glf(FLASH_CUT.lift)} * k;
      break;
    }
    case ${TRANSITION_ID.glitch}: {
      float p = 1.0 - P;
      if (p <= 0.0 || p >= 1.0) { o = p <= 0.0 ? a : b; break; }
      int step = clamp(int(floor(p * ${GLITCH_SWAPS.length}.0 + 1e-5)), 0, ${GLITCH_SWAPS.length - 1});
      float fringe = 2.0 * max(1.0, floor(FRINGE[step] * w / 2.0 + 0.5));
      const vec3 K = vec3(0.2126, 0.7152, 0.0722);
      float mid = dot(torn(x, y, p, step), K);
      vec3 cr = torn(x - fringe, y, p, step);
      vec3 cb = torn(x + fringe, y, p, step);
      float r = mid + cr.r - dot(cr, K);
      float bl = mid + cb.b - dot(cb, K);
      o = vec4(r, (mid - K.r * r - K.b * bl) / K.g, bl, 1.0);
      break;
    }
    case ${TRANSITION_ID.spin}: {
      float p = 1.0 - P;
      float th = ${glf(SPIN_ANGLE)} * cutEase(p) * (p < 0.5 ? 1.0 : -1.0);
      o = warp(x, y, p, th, cos(th) + max(w, h) / min(w, h) * abs(sin(th)));
      break;
    }
    default: break;
  }
  outColor = vec4(o.rgb, 1.0);
}
`
