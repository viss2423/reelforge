/**
 * Makes automatic edits of every length, number and kind of pictures and says what a viewer gets
 * to see of each (packages/core/test/reel/measure.ts). For work on the edits: run it before and
 * after, and look at the weakest cells.
 *
 *   node scripts/reel-matrix.mts                          the whole matrix, made-up pictures
 *   node scripts/reel-matrix.mts --seconds 5,10 --items 21 --kinds landscape --each
 *   --core <folder>   the engine of another checkout, to compare with
 *   --pool <file>     real pictures: [{ "asset": {…}, "file": "…" }]
 *   --draw <folder>   draws each reel (540x960) and a sheet of it; needs --pool and FFmpeg
 *   --fonts <folder>  the fonts of the packs, all in one folder
 *   --idea <id>  --style <id>  --seeds <n>  --songs slow,mid,fast  --json <file>
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type * as Core from '../packages/core/src/index.ts'
import {
  COUNTS,
  KINDS,
  LENGTHS,
  madeUp,
  makeReel,
  SONGS,
  type Cell,
  type Source,
} from '../packages/core/test/reel/matrix.ts'
import { alike, measureReel, type ReelMeasure } from '../packages/core/test/reel/measure.ts'

const { values: o } = parseArgs({
  options: {
    core: { type: 'string' },
    pool: { type: 'string' },
    draw: { type: 'string' },
    json: { type: 'string' },
    fonts: { type: 'string' },
    idea: { type: 'string' },
    style: { type: 'string' },
    seeds: { type: 'string', default: '2' },
    from: { type: 'string', default: '1' },
    seconds: { type: 'string', default: LENGTHS.join() },
    items: { type: 'string', default: COUNTS.join() },
    kinds: { type: 'string', default: KINDS.join() },
    songs: { type: 'string', default: SONGS.map((s) => s.name).join() },
    each: { type: 'boolean', default: false },
  },
})
const here = new URL('..', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const root = o.core ?? here
const core = (await import(pathToFileURL(`${root}/packages/core/src/index.ts`).href)) as typeof Core
const pool: Source[] = o.pool
  ? (JSON.parse(readFileSync(o.pool, 'utf8')) as Source[]).map((s) => ({
      ...s,
      asset: core.Asset.parse(s.asset),
    }))
  : madeUp(core)
const numbers = (s: string): number[] => s.split(',').map(Number)
const seeds = Array.from({ length: Number(o.seeds) }, (_, i) => i + Number(o.from))

interface Row {
  cell: Omit<Cell, 'seed' | 'song'>
  ideas: string[]
  reels: { cell: Cell; idea: string; m: ReelMeasure }[]
}
const rows: Row[] = []
for (const kind of KINDS.filter((k) => o.kinds.split(',').includes(k)))
  for (const items of numbers(o.items))
    for (const seconds of numbers(o.seconds)) {
      const row: Row = { cell: { seconds, items, kind }, ideas: [], reels: [] }
      for (const song of SONGS.filter((s) => o.songs.split(',').includes(s.name)))
        for (const seed of seeds) {
          const cell: Cell = {
            seconds,
            items,
            kind,
            song,
            seed,
            ...(o.idea ? { idea: o.idea } : {}),
            ...(o.style ? { style: o.style } : {}),
          }
          const made = makeReel(core, pool, cell)
          const m = measureReel(made.project, made.assets)
          row.reels.push({ cell, idea: made.idea, m })
          row.ideas.push(made.idea)
          if (o.draw) draw(made, cell, o.draw)
        }
      rows.push(row)
    }

const s = (us: number): string => (us / 1e6).toFixed(2)
const least = (xs: number[]): number => Math.min(...xs)
const line = (r: Row): string => {
  const ms = r.reels.map((x) => x.m)
  const bySong = SONGS.flatMap((song) => {
    const of = r.reels.filter((x) => x.cell.song === song)
    return of.length > 1 ? [alike(of[0]!.m, of[1]!.m)] : []
  })
  const each = ms.flatMap((m) => m.items)
  return [
    `${r.cell.kind.padEnd(9)} ${String(r.cell.items).padStart(2)} in ${String(r.cell.seconds).padStart(2)} s`,
    ms.every((m) => Math.abs(m.length - r.cell.seconds * 1e6) < 1000)
      ? 'exact'
      : `off ${s(Math.max(...ms.map((m) => Math.abs(m.length - r.cell.seconds * 1e6))))}`,
    `seen ${s(least(each.map((i) => i.seen)))}`,
    `whole ${s(least(each.map((i) => i.whole)))} (${Math.round((100 * each.filter((i) => i.whole >= 200_000 || i.covered > 0.9).length) / each.length)} %)`,
    `narrow ${(100 * least(ms.map((m) => m.narrowest))).toFixed(0)} %`,
    `idle ${s(Math.max(...ms.map((m) => m.idle)))}`,
    `layers ${Math.max(...ms.map((m) => m.layers))}/${Math.max(...ms.map((m) => m.videos))}`,
    `ways ${least(ms.map((m) => m.techniques.length))}`,
    `alike ${bySong.length ? Math.max(...bySong).toFixed(2) : '-'}`,
    [...new Set(r.ideas)].join(' '),
  ].join('  ')
}
for (const r of rows) {
  console.log(line(r))
  if (o.each)
    for (const x of r.reels)
      console.log(
        `    ${x.cell.song.name} ${x.cell.seed} ${x.idea}: ${x.m.techniques.join(', ')} | end ${s(x.m.ending)}, ${x.m.overlays} layers`,
      )
}
const all = rows.flatMap((r) => r.reels)
const items = all.flatMap((x) => x.m.items)
const share = (n: number, of: number): string => `${((100 * n) / of).toFixed(1)} %`
console.log(
  `\n${all.length} reels: ${share(all.filter((x) => Math.abs(x.m.length - x.cell.seconds * 1e6) < 1000).length, all.length)} exact, ` +
    `${share(items.filter((i) => i.whole >= 200_000 || i.covered > 0.9).length, items.length)} of pictures seen whole, ` +
    `${share(items.filter((i) => i.seen < 300_000).length, items.length)} seen for less than 0.3 s, ` +
    `${share(all.filter((x) => x.m.narrowest < 0.45).length, all.length)} with tiles under 45 %, ` +
    `${share(all.filter((x) => x.idea === 'none').length, all.length)} without an idea, ` +
    `${share(all.filter((x) => x.m.techniques.filter((t) => t !== 'push' && t !== 'pan').length === 0).length, all.length)} bare cuts, ` +
    `${share(all.filter((x) => x.m.idle > 3e6).length, all.length)} idle for over 3 s, ` +
    `at most ${Math.max(...all.map((x) => x.m.layers))} layers, ${Math.max(...all.map((x) => x.m.videos))} videos`,
)
if (o.json) writeFileSync(o.json, JSON.stringify(rows))

function draw(made: ReturnType<typeof makeReel>, cell: Cell, to: string): void {
  mkdirSync(`${to}/parts`, { recursive: true })
  const name = `${cell.kind}-${cell.items}in${cell.seconds}-${cell.song.name}-${cell.seed}-${made.idea}`
  const pack = JSON.parse(readFileSync(`${here}/packs/essentials/pack.json`, 'utf8')) as {
    animations: { id: string }[]
  }
  const resolveAnimation = (ref: string) => pack.animations.find((a) => a.id === ref.split('/')[1])
  const p = made.project
  const base = `${to}/parts/${name}`
  const text = p.tracks.some((t) => t.kind === 'text' && t.clips.length)
  if (text) writeFileSync(`${base}.ass`, core.buildAss(p, { resolveAnimation } as never))
  const r = core.compileRender(p, {
    assets: Object.fromEntries(
      Object.values(made.assets).flatMap((a) =>
        made.files[a.id]
          ? [
              [
                a.id,
                {
                  path: made.files[a.id],
                  kind: a.kind,
                  width: a.width,
                  height: a.height,
                  duration: a.duration,
                  fps: a.fps,
                  hasAudio: false,
                  hasVideo: true,
                  rotation: 0,
                },
              ],
            ]
          : [],
      ),
    ),
    settings: core.ExportSettings.parse({ normalizeLoudness: false }),
    fontsDir: o.fonts ?? `${root}/packs/fonts`,
    size: { width: 540, height: 960 },
    ...(text ? { assPath: `${base}.ass` } : {}),
    resolveMatte: () => undefined,
    resolveLut: () => undefined,
    resolveSticker: () => undefined,
    resolveEffect: () => undefined,
    resolveAnimation,
    encoder: {
      video: 'libx264',
      args: [
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-threads',
        '4',
        '-crf',
        '18',
        '-pix_fmt',
        'yuv420p',
      ],
    },
    filterGraphPath: `${base}.txt`,
    output: `${to}/${name}.mp4`,
  } as never)
  writeFileSync(r.filterGraphPath!, r.filterGraph)
  const quiet = ['-nostdin', '-v', 'error', '-y']
  const made2 = spawnSync(
    'ffmpeg',
    [
      ...quiet,
      '-filter_threads',
      '4',
      '-filter_complex_threads',
      '4',
      ...r.args.filter((a) => a !== '-y'),
    ],
    { encoding: 'utf8' },
  )
  if (made2.status) console.log(name, made2.stderr.slice(0, 800))
  const fps = cell.seconds <= 7 ? 8 : cell.seconds <= 15 ? 4 : 2
  const cols = 12
  spawnSync('ffmpeg', [
    ...quiet,
    '-i',
    `${to}/${name}.mp4`,
    '-vf',
    `fps=${fps},scale=150:-2,tile=${cols}x${Math.ceil((cell.seconds * fps) / cols)}:padding=4:color=0x808080`,
    '-frames:v',
    '1',
    `${to}/${name}.jpg`,
  ])
}
