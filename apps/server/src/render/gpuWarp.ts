/**
 * Whether the graphics chip may move the photos of a save (core `compile/warp.ts`): FFmpeg has to
 * find an OpenCL device, and that device has to give back the right picture. Asked once for each
 * run of the app, when the first video is saved. If it ever fails in the middle of a save, that
 * save and all others are made without it.
 *
 * `REELFORGE_HWACCEL=off` turns it off like everything else FFmpeg does on the graphics chip.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { escapeFilterPath, Warps, type Affine } from '@reelforge/core'
import type { Logger, Toolchain } from '../contracts.ts'
import { run } from '../media/ffmpeg.ts'
import { hwaccelMode } from '../media/hwdecode.ts'

/** The maker of a device, by the encoder that works here: that chip is at work anyway. */
const MAKER: readonly (readonly [encoder: RegExp, device: RegExp])[] = [
  [/_nvenc$/, /nvidia/i],
  [/_amf$/, /amd|advanced micro|radeon/i],
  [/_qsv$/, /intel/i],
]

/** The devices in what FFmpeg says when it is asked for any graphics chip, best one first. */
export const devicesIn = (text: string, encoder: string): string[] => {
  const maker = MAKER.find(([e]) => e.test(encoder))?.[1]
  const found = [...text.matchAll(/\] (\d+\.\d+): (.+)/g)].map((m) => ({
    at: m[1]!,
    mine: maker?.test(m[2]!) ?? false,
  }))
  return [...new Set(found.toSorted((a, b) => +b.mine - +a.mine).map((d) => d.at))]
}

const SIDE = 64
const PICTURE = (x: number, y: number): number => (x * 3 + y * 2) & 255
/** Two frames: a little smaller and between the pixels, then as it is. */
const FRAMES: readonly Affine[] = [
  [0.75, 0, 3.25, 0, 0.75, 5.5],
  [1, 0, 0, 0, 1, 0],
]

/** What the first plane has to look like, frame after frame. */
const expected = (): number[] =>
  FRAMES.flatMap(([a, b, c, d, e, f]) =>
    Array.from({ length: SIDE * SIDE }, (_, i) => {
      const [X, Y] = [i % SIDE, Math.floor(i / SIDE)]
      const [u, v] = [Math.round((a * X + b * Y + c) * 256), Math.round((d * X + e * Y + f) * 256)]
      const [x, y, p, q] = [u >> 8, v >> 8, u & 255, v & 255]
      const at = (i: number, j: number): number =>
        PICTURE(Math.min(SIDE - 1, i), Math.min(SIDE - 1, j))
      const sum =
        (256 - q) * ((256 - p) * at(x, y) + p * at(x + 1, y)) +
        q * ((256 - p) * at(x, y + 1) + p * at(x + 1, y + 1))
      return (sum + 32_768) >> 16
    }),
  )

/** Moves a known picture on `device`; throws when it does not come back as it should. */
async function tryDevice(ffmpeg: string, device: string, tmp: string): Promise<void> {
  const dir = await mkdtemp(path.join(tmp, 'warp-'))
  try {
    const warps = new Warps((n) => path.join(dir, `${n}.cl`))
    const { kernel } = warps.add(SIDE, FRAMES)!
    const [program] = warps.programs()
    await writeFile(program!.path, program!.text)
    const graph =
      `nullsrc=s=${SIDE}x${SIDE}:r=30:d=1,format=yuv420p,geq=lum='mod(X*3+Y*2,256)':cb=128:cr=128,` +
      `trim=end_frame=1,hwupload,loop=loop=1:size=1:start=0,setpts=N,` +
      `program_opencl=source=${escapeFilterPath(program!.path)}:kernel=${kernel}:size=${SIDE}x${SIDE},hwdownload,format=yuv420p,` +
      `extractplanes=y`
    const { stdout } = await run(
      ffmpeg,
      [
        ...['-hide_banner', '-nostdin', '-v', 'error', '-init_hw_device', `opencl=warp:${device}`],
        ...['-filter_hw_device', 'warp', '-filter_complex', graph, '-frames:v', '2'],
        ...['-f', 'rawvideo', 'pipe:1'],
      ],
      { captureStdout: true, timeoutMs: 20_000 },
    )
    const right = expected()
    if (stdout.length !== right.length || right.some((v, i) => Math.abs(v - stdout[i]!) > 1))
      throw new Error('it gives back another picture')
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

let asked: Promise<string | undefined> | undefined
let off = false

/** The OpenCL device that moves the photos, if there is one that can. */
export const warpDevice = (
  tools: Pick<Toolchain, 'ffmpeg' | 'hwEncoders'>,
  tmp: string,
  log: Logger,
): Promise<string | undefined> => {
  // Without an encoder that works there is no graphics chip to speak of (a virtual machine).
  const encoder = tools.hwEncoders.h264 ?? tools.hwEncoders.hevc
  if (off || !encoder || hwaccelMode() !== 'auto') return Promise.resolve(undefined)
  asked ??= (async () => {
    // Asked for any, FFmpeg takes the only one, or says which there are.
    const said = await run(
      tools.ffmpeg,
      [
        ...['-hide_banner', '-nostdin', '-v', 'verbose'],
        ...['-init_hw_device', 'opencl=warp:,device_type=gpu'],
        ...['-f', 'lavfi', '-i', 'nullsrc=s=64x64:r=1', '-frames:v', '1', '-f', 'null', '-'],
      ],
      { timeoutMs: 20_000 },
    ).then(
      (r) => r.stderr,
      (err: unknown) => String((err as { stderr?: unknown }).stderr ?? err),
    )
    for (const device of devicesIn(said, encoder)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the first that works is taken
        await tryDevice(tools.ffmpeg, device, tmp)
        return device
      } catch (err) {
        log.warn({ device, err: String(err).slice(0, 500) }, 'graphics chip cannot move photos')
      }
    }
    return undefined
  })()
  return asked
}

/** It failed in a save: not used again until the app starts anew. */
export const stopWarps = (reason: string, log: Logger): void => {
  if (off) return
  off = true
  log.warn({ reason }, 'photos are moved by the processor from now on')
}

/** FFmpeg's words when OpenCL is what failed, and not the encoder or a file. */
export const isWarpFailure = (stderr: string): boolean =>
  /opencl|hwupload|hwdownload|CL_[A-Z]+_|ptxas|kernel "?w\d/i.test(stderr)

/** Test seam. */
export const resetWarpsForTests = (): void => {
  asked = undefined
  off = false
}
