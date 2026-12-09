/**
 * Music end to end: a real song-like fixture → the real beat tracker → core music ops (insert
 * the bed, cut on its beats, duck under a voice-over) → export → measured on the output:
 *
 * - loudness: integrated level and true peak with `ebur128=peak=true` (social targets:
 *   −14 LUFS ±1, true peak ≤ −1 dBTP);
 * - beat alignment: every cut found in the rendered picture vs the song's true beats;
 * - clicks: the sample-to-sample jump at a hard cut vs the waveform's own steepest slope.
 *
 * Small (720p draft, ≤ 9 s) and one export at a time: render tests share CI memory.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  insertMusicClip,
  mainTrackLayout,
  syncToBeats,
  type Asset,
  type Project,
} from '@reelforge/core'
import type { ExportPayload } from '../../src/contracts.ts'
import { analyzeBeats } from '../../src/ai/beats/index.ts'
import { assetFile } from '../../src/paths.ts'
import { runExport } from '../../src/render/index.ts'
import {
  FFMPEG,
  addFixture,
  createEnv,
  fakeJob,
  ffmpegAvailable,
  mainClips,
  makeProject,
  run,
  type Env,
} from './harness.ts'

const HAVE_FFMPEG = ffmpegAvailable()
const FPS = 30
const BPM = 123
const PERIOD = 60 / BPM
const OFFSET = 0.25
/** The song's true beat times (s). */
const TRUE_BEATS = Array.from({ length: 80 }, (_, k) => OFFSET + k * PERIOD)

const COLOURS = ['red', 'lime', 'blue', 'yellow'] as const
const small = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-pix_fmt', 'yuv420p']

/** Integrated loudness (LUFS) and true peak (dBTP) of a file's audio. */
const loudness = async (file: string): Promise<{ I: number; TP: number }> => {
  const out = await new Promise<string>((resolve, reject) => {
    void import('node:child_process').then(({ spawn }) => {
      const child = spawn(
        FFMPEG,
        [
          '-hide_banner',
          '-nostdin',
          '-i',
          file,
          '-map',
          '0:a',
          '-af',
          'ebur128=peak=true',
          '-f',
          'null',
          '-',
        ],
        { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
      )
      let err = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (d: string) => (err = (err + d).slice(-4000)))
      child.once('error', reject)
      child.once('close', () => resolve(err))
    })
  })
  const I = /Integrated loudness:\s*I:\s*(-?[\d.]+)\s*LUFS/.exec(out)
  const TP = /True peak:\s*Peak:\s*(-?[\d.]+|-inf)\s*dBFS/.exec(out)
  if (!I || !TP) throw new Error(`no ebur128 summary: ${out.slice(-600)}`)
  return { I: Number(I[1]), TP: TP[1] === '-inf' ? -Infinity : Number(TP[1]) }
}

/** Times (s) where the picture's colour changes (frame-exact, from a 1×1 decode). */
const pictureCuts = async (file: string): Promise<number[]> => {
  const raw = await run(FFMPEG, [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-i',
    file,
    '-vf',
    'scale=1:1:flags=area',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ])
  const cuts: number[] = []
  for (let f = 1; f * 3 + 2 < raw.length; f++) {
    let d = 0
    for (let c = 0; c < 3; c++) d += Math.abs(raw[f * 3 + c]! - raw[(f - 1) * 3 + c]!)
    if (d > 60) cuts.push(f / FPS)
  }
  return cuts
}

/** Mono 48 kHz float PCM of a file's audio. */
const pcm = async (file: string): Promise<Float32Array> => {
  const buf = await run(FFMPEG, [
    '-hide_banner',
    '-nostdin',
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:a',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    'f32le',
    '-',
  ])
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4))
}

describe.skipIf(!HAVE_FFMPEG)('music: loudness, beat-synced cuts and clicks (real renders)', () => {
  let env: Env
  let song: Asset

  const exportProject = async (project: Project, settings: Partial<ExportPayload['settings']>) => {
    env.store.projects.set(project.id, project)
    const job = fakeJob<ExportPayload>(env, 'export', {
      projectId: project.id,
      settings: {
        resolution: '720p',
        quality: 'draft',
        encoder: 'cpu',
        ...settings,
      } as ExportPayload['settings'],
    })
    return runExport(job.ctx)
  }

  beforeAll(async () => {
    env = await createEnv()
    // A song-like loop at 123 BPM: kick + bass on every beat, accented bar starts, a pad.
    const kick = `exp(-mod(t-${OFFSET},${PERIOD})*22)*gte(t,${OFFSET})`
    const accent = `(1+0.7*lt(mod(t-${OFFSET},${4 * PERIOD}),${PERIOD / 2}))`
    song = await addFixture(env, {
      id: 'song',
      kind: 'audio',
      name: 'song.m4a',
      args: [
        '-f',
        'lavfi',
        '-i',
        `aevalsrc='0.35*${accent}*${kick}*sin(2*PI*58*t)+0.25*${kick}*sin(2*PI*1800*t)*exp(-mod(t-${OFFSET},${PERIOD})*60)+0.08*sin(2*PI*220*t)+0.06*sin(2*PI*277*t)':s=44100:d=30`,
        '-ac',
        '2',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
      ],
      meta: { duration: 30_000_000, hasAudio: true, hasVideo: false },
    })
    for (const c of COLOURS)
      await addFixture(env, {
        id: c,
        kind: 'video',
        name: `${c}.mp4`,
        args: ['-f', 'lavfi', '-i', `color=c=${c}:s=360x640:r=30:d=6`, ...small],
        meta: {
          width: 360,
          height: 640,
          fps: 30,
          duration: 6_000_000,
          hasAudio: false,
          hasVideo: true,
        },
      })
    // "Speech": a 300 Hz voice that talks 0.6 s of every second.
    await addFixture(env, {
      id: 'vo',
      kind: 'audio',
      name: 'vo.wav',
      args: ['-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*300*t)*lt(mod(t,1),0.6)':s=48000:d=6"],
      meta: { duration: 6_000_000, hasAudio: true, hasVideo: false },
    })
    // Sine-tone footage for the click test (440 Hz: a cut lands mid-cycle).
    await addFixture(env, {
      id: 'tone',
      kind: 'video',
      name: 'tone.mp4',
      args: [
        '-f',
        'lavfi',
        '-i',
        'color=c=gray:s=360x640:r=30:d=4',
        '-f',
        'lavfi',
        '-i',
        'sine=f=440:r=48000:d=4',
        ...small,
        '-c:a',
        'pcm_s16le',
        '-shortest',
      ],
      meta: {
        width: 360,
        height: 640,
        fps: 30,
        duration: 4_000_000,
        hasAudio: true,
        hasVideo: true,
      },
    })
    // The real beat tracker on the song (what the music import stores on the asset).
    const r = await analyzeBeats({
      ffmpeg: FFMPEG,
      file: assetFile(env.paths, song, 'original'),
      channels: 2,
    })
    song = {
      ...song,
      beats: r.beats,
      music: {
        source: 'test',
        trackId: 'test:1',
        title: 'Loop',
        artist: '',
        licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
        bpm: r.bpm,
        downbeats: r.downbeats,
      },
    }
    env.store.putAsset(song)
  }, 120_000)

  afterAll(async () => {
    await env?.dispose()
  })

  it(
    'cuts land on the beat and the mix hits −14 LUFS / ≤ −1 dBTP with a ducked voice-over',
    { timeout: 120_000 },
    async () => {
      const project = makeProject([
        {
          kind: 'main',
          clips: mainClips(
            COLOURS.map((c, i) => ({
              duration: [2_300_000, 2_100_000, 2_700_000, 1_900_000][i]!,
              assetId: c,
            })),
          ),
        },
        { kind: 'audio', clips: [] },
        {
          kind: 'audio',
          clips: [
            {
              id: 'v',
              type: 'audio',
              assetId: 'vo',
              start: 500_000,
              duration: 6_000_000,
              role: 'voiceover',
            },
          ],
        },
      ])
      const assets = Object.fromEntries(env.store.listAssets().map((a) => [a.id, a]))
      const bed = insertMusicClip(project, { asset: song, sourceStart: 0, duck: true })
      syncToBeats(
        project,
        project.markers.filter((m) => m.kind === 'beat').map((m) => m.t),
      )
      // The bed follows the (now shorter) picture.
      bed.duration = mainTrackLayout(project).at(-1)!.end
      expect(assets.song).toBeDefined()

      const result = await exportProject(project, { loudnessTarget: -14 })
      const { I, TP } = await loudness(result.file)

      const cuts = await pictureCuts(result.file)
      const planned = mainTrackLayout(project)
        .slice(0, -1)
        .map((e) => e.end / 1e6)
      expect(cuts).toHaveLength(planned.length)
      const err = cuts.map((t) => Math.min(...TRUE_BEATS.map((b) => Math.abs(b - t))))
      const meanMs = (1000 * err.reduce((a, b) => a + b, 0)) / err.length
      const maxMs = 1000 * Math.max(...err)
      console.info(
        `[music e2e] loudness I=${I} LUFS TP=${TP} dBTP · cuts ${cuts.map((c) => c.toFixed(3)).join(', ')} · beat error mean ${meanMs.toFixed(1)} ms, max ${maxMs.toFixed(1)} ms (1 frame = 33.3 ms)`,
      )
      expect(Math.abs(I - -14)).toBeLessThanOrEqual(1)
      expect(TP).toBeLessThanOrEqual(-1)
      // Every cut within one frame of a true beat of the song.
      expect(maxMs).toBeLessThanOrEqual(1000 / FPS + 1)
    },
  )

  it('hard cuts do not click', { timeout: 60_000 }, async () => {
    // Two tone clips cut 1.337 s and 0.5 s in: the second starts at another phase.
    const project = makeProject([
      {
        kind: 'main',
        clips: mainClips([
          { duration: 1_400_000, assetId: 'tone', in: 0 },
          { duration: 1_400_000, assetId: 'tone', in: 512_345 },
        ]),
      },
    ])
    const result = await exportProject(project, { normalizeLoudness: false })
    const x = await pcm(result.file)
    const cut = Math.round(1.4 * 48_000)
    const jump = (a: number, b: number): number => {
      let m = 0
      for (let i = Math.max(1, a); i < Math.min(x.length, b); i++)
        m = Math.max(m, Math.abs(x[i]! - x[i - 1]!))
      return m
    }
    // The tone's own steepest slope (away from the cut) vs the biggest jump at the cut.
    const steady = jump(cut - 24_000, cut - 4_800)
    const atCut = jump(cut - 480, cut + 480)
    console.info(
      `[music e2e] click: jump at cut ${atCut.toFixed(4)} vs tone slope ${steady.toFixed(4)} (ratio ${(atCut / steady).toFixed(2)})`,
    )
    expect(atCut).toBeLessThanOrEqual(1.5 * steady)
  })
})
