/**
 * Warps worked out by the graphics chip.
 *
 * Moving a photo by fractions of a pixel is by far the dearest step of a save: `perspective`
 * works out where each of two million pixels comes from anew for every frame, on one core, and
 * then samples them without vector instructions. The same sum is nothing for a graphics chip. It
 * is told the place of the picture in every frame as a table, and calculates in whole numbers
 * exactly as `perspective` does (256ths of a pixel, bilinear, half up), so that a save looks the
 * same wherever it was made.
 *
 * FFmpeg compiles a program for each filter that uses it. The drivers keep what they have
 * compiled, so the tables of many warps share one file, up to what a driver takes.
 */

/** Where in the source the pixel (U, V) of a frame comes from: x = a·U + b·V + c, y = d·U + e·V + f. */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number]

export interface WarpProgram {
  path: string
  text: string
}

/** Constants of one program: 64 KiB is what every driver has to offer, NVIDIA's takes no more. */
const TABLE_BYTES = 60_000
/** One frame: six 32-bit numbers. */
const ROW_BYTES = 24
/** Steps between two pixels as 8.24, positions as 16.16 fixed point numbers. */
const STEP = 2 ** 24
const PLACE = 2 ** 16

const HEAD = `__constant sampler_t EDGE = CLK_NORMALIZED_COORDS_FALSE | CLK_ADDRESS_CLAMP_TO_EDGE | CLK_FILTER_NEAREST;
int at(__read_only image2d_t src, int x, int y) {
  return convert_int(read_imagef(src, EDGE, (int2)(x, y)).x * 255.0f + 0.5f);
}
void warp(__write_only image2d_t dst, __read_only image2d_t src, int width, __constant int *m) {
  int2 p = (int2)(get_global_id(0), get_global_id(1));
  int half_size = get_image_width(dst) < width ? 1 : 0;
  long X = p.x << half_size, Y = p.y << half_size;
  int u = (int)((m[0] * X + m[1] * Y + ((long)m[2] << 8) + 32768) >> 16) >> half_size;
  int v = (int)((m[3] * X + m[4] * Y + ((long)m[5] << 8) + 32768) >> 16) >> half_size;
  int x = u >> 8, y = v >> 8, a = u & 255, b = v & 255;
  int sum = (256 - b) * ((256 - a) * at(src, x, y) + a * at(src, x + 1, y)) +
            b * ((256 - a) * at(src, x, y + 1) + a * at(src, x + 1, y + 1));
  write_imagef(dst, p, (float4)((float)((sum + 32768) >> 16) / 255.0f));
}
`

/** The programs of one graph. */
export class Warps {
  readonly #path: (n: number) => string
  readonly #files: { tables: string[]; bytes: number }[] = []
  #next = 0

  constructor(path: (n: number) => string) {
    this.#path = path
  }

  /** A kernel for frames `width` pixels wide; undefined for one the program cannot hold. */
  add(width: number, frames: readonly Affine[]): { path: string; kernel: string } | undefined {
    const bytes = frames.length * ROW_BYTES
    const fits = frames.every(
      ([a, b, c, d, e, f]) =>
        [a, b, d, e].every((s) => Math.abs(s) < 127) && [c, f].every((p) => Math.abs(p) < 32_000),
    )
    if (bytes === 0 || bytes > TABLE_BYTES || !fits) return undefined
    let file = this.#files.at(-1)
    if (!file || file.bytes + bytes > TABLE_BYTES)
      this.#files.push((file = { tables: [], bytes: 0 }))
    file.bytes += bytes
    const id = this.#next++
    const rows = frames.map(([a, b, c, d, e, f]) =>
      [a * STEP, b * STEP, c * PLACE, d * STEP, e * STEP, f * PLACE].map((v) => Math.round(v)),
    )
    file.tables.push(
      `__constant int m${id}[] = {${rows.join(',')}};\n` +
        `__kernel void w${id}(__write_only image2d_t dst, unsigned int n, __read_only image2d_t src) {` +
        ` warp(dst, src, ${width}, m${id} + 6 * min(n, ${frames.length - 1}u)); }\n`,
    )
    return { path: this.#path(this.#files.length - 1), kernel: `w${id}` }
  }

  programs(): WarpProgram[] {
    return this.#files.map((f, i) => ({ path: this.#path(i), text: HEAD + f.tables.join('') }))
  }
}
