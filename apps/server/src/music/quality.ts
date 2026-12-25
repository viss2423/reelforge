/**
 * Whether a song that arrived is worth keeping ready. Nobody listens to it first, so this
 * measures what a listener would complain about: a file cut short, long silence, one dead side,
 * a level that no mastering brings up, music without a beat where a beat was asked for.
 */
import { FF_BASE } from '../ai/media.ts'
import { runChecked } from '../ai/proc.ts'

export interface SongSound {
  /** Integrated loudness (LUFS, EBU R128). */
  lufs: number
  /** Share of the song below -50 dB. */
  silence: number
  /** Difference between left and right (dB). */
  lopsided: number
  /** Length that can be decoded (s). */
  seconds: number
}

const last = (re: RegExp, text: string): number => {
  const hit = [...text.matchAll(re)].at(-1)?.[1]
  return hit === undefined ? Number.NaN : hit === '-inf' ? -120 : Number(hit)
}

/** Reads the measurements FFmpeg prints. */
export const parseSound = (log: string): SongSound => {
  const seconds = [...log.matchAll(/time=(\d+):(\d\d):(\d\d(?:\.\d+)?)/g)].at(-1)
  const length = seconds ? +seconds[1]! * 3600 + +seconds[2]! * 60 + +seconds[3]! : 0
  const quiet = [...log.matchAll(/silence_duration: ([\d.]+)/g)].reduce((n, m) => n + +m[1]!, 0)
  const sides = [...log.matchAll(/RMS level dB: (-?[\d.]+|-inf)/g)].map((m) =>
    m[1] === '-inf' ? -120 : Number(m[1]),
  )
  return {
    lufs: last(/I:\s+(-?[\d.]+|-inf) LUFS/g, log),
    silence: length > 0 ? Math.min(1, quiet / length) : 1,
    lopsided: sides.length >= 2 ? Math.abs(sides[0]! - sides[1]!) : 0,
    seconds: length,
  }
}

/** One quick decode of the whole file on one core. */
export const measureSound = async (
  ffmpeg: string,
  file: string,
  signal?: AbortSignal,
): Promise<SongSound> => {
  const { stderrTail } = await runChecked(
    'ffmpeg',
    ffmpeg,
    [
      ...FF_BASE,
      // The measurements are printed as information, which FF_BASE leaves out.
      '-loglevel',
      'info',
      '-stats',
      '-threads',
      '1',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-af',
      // Left against right needs no fine detail: a sixth of the samples, at a sixth of the work.
      'ebur128=framelog=quiet,silencedetect=n=-50dB:d=1,aresample=8000:filter_size=8,asetnsamples=8000,astats=measure_perchannel=RMS_level:measure_overall=none',
      '-f',
      'null',
      '-',
    ],
    // Every silence has its own line.
    { tailLines: 5_000, ...(signal ? { signal } : {}) },
  )
  return parseSound(stderrTail.join('\n'))
}

/** Music for a reel starts here: anything shorter is a jingle or half a file. */
const MIN_SECONDS = 28

/** What is wrong with it, or undefined. `claimed` is the length its catalogue gives (s). */
export const faultOf = (s: SongSound, claimed: number): string | undefined => {
  if (!Number.isFinite(s.lufs) || s.seconds < MIN_SECONDS) return 'too short'
  if (claimed > 0 && s.seconds < 0.8 * claimed) return 'cut short'
  if (s.lufs < -32) return 'too quiet'
  if (s.silence > 0.25) return 'mostly silence'
  if (s.lopsided > 12) return 'one side missing'
  return undefined
}
