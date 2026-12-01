/**
 * Shot-boundary benchmark: FFmpeg `scdet` vs TransNetV2 (CPU / DirectML).
 *
 *   node bench/shots.ts <outDir> [realClip…]
 *
 * 1. A synthetic reel with exact ground truth is built from stills of the real clips (Ken
 *    Burns moves, so every shot has motion) plus real single-shot footage: hard cuts,
 *    dissolves, fades through black, wipes, and distractors that are NOT cuts (a camera
 *    flash, a fast whip pan, a strobe). Precision / recall / F1 are counted with a ±2 frame
 *    tolerance (gradual transitions: anywhere inside the transition ±2 frames).
 * 2. Real clips (Sintel trailer, Tears of Steel): cut lists of both methods and where they
 *    disagree, for manual checking.
 * Speed is reported as analysed frames per second of wall time (decode included), on the
 * 640 px proxy-sized file, like the server does.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { releaseIdleSessions } from '../src/ai/onnx.ts'
import { detectScenes } from '../src/ai/scenes.ts'
import { detectShots, findShotModel } from '../src/ai/shots/transnet.ts'
import { findFfmpeg } from './ffmpeg.ts'

const out = process.argv[2] ?? 'C:/tmp/rfm/shots'
const real = process.argv.slice(3)
mkdirSync(out, { recursive: true })
const ffmpeg = findFfmpeg()
const model = findShotModel({
  models:
    process.env.REELFORGE_MODELS ??
    path.join(process.env.USERPROFILE ?? '', '.reelforge', 'models'),
})
if (!model) throw new Error('TransNetV2 not installed (models/shots/transnetv2.onnx)')
const FPS = 25
const ff = (args: string[]): void => {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}

interface Truth {
  /** Shot start (s) for hard cuts; [from, to] for gradual transitions. */
  at: number
  to?: number
  kind: string
}

/** Synthetic reel: returns the file and the ground truth. */
const buildSynthetic = (): { file: string; truth: Truth[]; duration: number } => {
  const [sintel, tos] = real
  if (!sintel || !tos) throw new Error('pass the Sintel trailer and Tears of Steel clips')
  const dir = path.join(out, 'synth')
  mkdirSync(dir, { recursive: true })
  // Mid-shot times (checked by eye) → stills.
  const stills: Array<[string, number]> = [
    [sintel, 2.5],
    [sintel, 6.8],
    [sintel, 11],
    [sintel, 20],
    [sintel, 30.5],
    [sintel, 40],
    [tos, 2],
    [tos, 7],
    [tos, 12],
    [tos, 16.5],
    [tos, 28],
    [tos, 40],
  ]
  // Each shot: [kind, seconds]. Distractor shots carry their effect inside.
  type Shot = {
    src: string
    dur: number
    fx?: 'flash' | 'whip' | 'strobe'
    clip?: [string, number]
  }
  const shots: Shot[] = stills.map(([f, t], i) => ({
    src: `${path.basename(f)}@${t}`,
    dur: 2 + (i % 3),
    clip: [f, t],
  }))
  shots[2]!.fx = 'flash'
  shots[5]!.fx = 'whip'
  shots[8]!.fx = 'strobe'
  // Real single-shot footage (Tears of Steel 43–56 s is one long take).
  const realShots = [
    { src: 'tos@43', dur: 4, video: [tos, 43] as [string, number] },
    { src: 'tos@26', dur: 4, video: [tos, 26] as [string, number] },
  ]
  const segs: Array<{ file: string; dur: number }> = []
  shots.forEach((s, i) => {
    const file = path.join(dir, `s${i}.mp4`)
    const n = s.dur * FPS
    const [f, t] = s.clip!
    const zoom =
      s.fx === 'whip'
        ? `zoompan=z=1.6:x='(iw-iw/zoom)*min(1,max(0,(on-${n / 2 - 6})/12))':y='ih/2-(ih/zoom/2)':d=${n}:s=640x360:fps=${FPS}`
        : `zoompan=z='1.05+0.15*on/${n}':x='iw/2-(iw/zoom/2)+${i % 2 ? '' : '-'}20*on/${n}':y='ih/2-(ih/zoom/2)':d=${n}:s=640x360:fps=${FPS}`
    const fx =
      s.fx === 'flash'
        ? `,eq=brightness=0.7:enable='between(n,${n / 2},${n / 2 + 1})'`
        : s.fx === 'strobe'
          ? `,eq=brightness=0.5:enable='lt(mod(n,6),1)*gt(n,10)'`
          : ''
    if (!existsSync(file))
      ff([
        '-ss',
        String(t),
        '-i',
        f,
        '-frames:v',
        '1',
        '-filter_complex',
        `[0:v]scale=1280:720,setsar=1,${zoom}${fx},format=yuv420p[v]`,
        '-map',
        '[v]',
        '-frames:v',
        String(n),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        file,
      ])
    segs.push({ file, dur: s.dur })
    if (i === 3 || i === 9) {
      const r = realShots[i === 3 ? 0 : 1]!
      const rf = path.join(dir, `r${i}.mp4`)
      if (!existsSync(rf))
        ff([
          '-ss',
          String(r.video[1]),
          '-i',
          r.video[0],
          '-t',
          String(r.dur),
          '-vf',
          `scale=640:360,setsar=1,fps=${FPS},format=yuv420p`,
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '20',
          rf,
        ])
      segs.push({ file: rf, dur: r.dur })
    }
  })
  // Transitions between consecutive segments.
  const kinds = ['cut', 'dissolve', 'cut', 'fadeblack', 'cut', 'wipeleft', 'dissolve', 'cut']
  const TD = 0.6
  const truth: Truth[] = []
  const inputs = segs.flatMap((s) => ['-i', s.file])
  let graph = segs
    .map((_, i) => `[${i}:v]fps=${FPS},settb=AVTB,setpts=PTS-STARTPTS[n${i}];`)
    .join('')
  let label = '[n0]'
  let t = segs[0]!.dur
  segs.slice(1).forEach((s, k) => {
    const kind = kinds[k % kinds.length]!
    const next = `[n${k + 1}]`
    const o = `[x${k}]`
    if (kind === 'cut') {
      graph += `${label}${next}concat=n=2:v=1:a=0${o};`
      truth.push({ at: t, kind })
      t += s.dur
    } else {
      const offset = t - TD
      const transition = kind === 'dissolve' ? 'fade' : kind
      graph += `${label}${next}xfade=transition=${transition}:duration=${TD}:offset=${offset.toFixed(3)}${o};`
      truth.push({ at: offset, to: offset + TD, kind })
      t = offset + s.dur
    }
    label = o
  })
  const file = path.join(out, 'synthetic.mp4')
  if (!existsSync(file))
    ff([
      ...inputs,
      '-filter_complex',
      `${graph}${label}format=yuv420p[v]`,
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-g',
      '30',
      file,
    ])
  writeFileSync(path.join(out, 'synthetic.truth.json'), JSON.stringify(truth, null, 1))
  return { file, truth, duration: t }
}

const score = (
  cuts: readonly number[],
  truth: readonly Truth[],
): { tp: number; fp: number; fn: number; f1: number; missed: string[]; extra: number[] } => {
  const tol = 2 / FPS
  const used = new Set<number>()
  let tp = 0
  const missed: string[] = []
  for (const g of truth) {
    const lo = g.at - tol
    const hi = (g.to ?? g.at) + tol
    const k = cuts.findIndex((c, i) => !used.has(i) && c / 1e6 >= lo && c / 1e6 <= hi)
    if (k >= 0) {
      used.add(k)
      tp++
    } else missed.push(`${g.kind}@${g.at.toFixed(2)}`)
  }
  const extra = cuts.filter((_, i) => !used.has(i)).map((c) => Math.round(c / 1e4) / 100)
  const fp = extra.length
  const fn = truth.length - tp
  const f1 = (2 * tp) / Math.max(1, 2 * tp + fp + fn)
  return { tp, fp, fn, f1, missed, extra }
}

const methods = (process.env.METHODS ?? 'scdet,transnet-cpu,transnet-dml').split(',')
const runAll = async (file: string, fps: number) => {
  const res: Record<string, { cuts: number[]; s: number; fps: number }> = {}
  for (const m of methods) {
    const t0 = performance.now()
    let cuts: number[]
    let frames = 0
    if (m === 'scdet') {
      cuts = await detectScenes({ ffmpeg, file })
      frames = 0
    } else {
      const r = await detectShots({
        ffmpeg,
        file,
        model: model,
        fps,
        provider: m.endsWith('dml') ? 'dml' : 'cpu',
      })
      cuts = r.cuts
      frames = r.frames
    }
    const s = (performance.now() - t0) / 1000
    res[m] = { cuts, s, fps: frames / s }
  }
  return res
}

const synth = buildSynthetic()
console.log(`synthetic reel: ${synth.duration.toFixed(1)} s, ${synth.truth.length} transitions`)
const sr = await runAll(synth.file, FPS)
for (const [m, r] of Object.entries(sr)) {
  const sc = score(r.cuts, synth.truth)
  console.log(
    `  ${m.padEnd(13)} P ${(sc.tp / Math.max(1, sc.tp + sc.fp)).toFixed(2)} R ${(sc.tp / synth.truth.length).toFixed(2)} F1 ${sc.f1.toFixed(2)}  ${r.s.toFixed(1)} s${r.fps ? ` ${r.fps.toFixed(0)} frames/s` : ''}  missed [${sc.missed.join(', ')}] extra [${sc.extra.join(', ')}]`,
  )
}
for (const f of real) {
  const proxy = path.join(out, `${path.parse(f).name}.640.mp4`)
  if (!existsSync(proxy))
    ff([
      '-i',
      f,
      '-vf',
      'scale=640:-2',
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-g',
      '30',
      proxy,
    ])
  const fps = 24
  const r = await runAll(proxy, fps)
  console.log(path.basename(f))
  for (const [m, x] of Object.entries(r))
    console.log(
      `  ${m.padEnd(13)} ${x.s.toFixed(1)} s${x.fps ? ` ${x.fps.toFixed(0)} frames/s` : ''}  [${x.cuts.map((c) => (c / 1e6).toFixed(2)).join(' ')}]`,
    )
}
releaseIdleSessions()
process.exit(0)
