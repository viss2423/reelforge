#!/usr/bin/env node
/**
 * Writes `<file>.br` (Brotli quality 11) next to every compressible file of the web build, so
 * the server sends the smallest encoding without compressing on each request (on-the-fly
 * compression uses quality 5 to keep TTFB low). Runs after `vite build` (and the service
 * worker build). Source maps are skipped: only DevTools fetches them.
 *
 * `node scripts/precompress.mjs [distDir]`
 */
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompress, constants } from 'node:zlib'
import { promisify } from 'node:util'

const br = promisify(brotliCompress)
const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.resolve(
  process.argv[2] ?? process.env.RF_E2E_WEB_DIST ?? path.join(here, '..', 'dist'),
)
const COMPRESSIBLE = /\.(?:js|mjs|css|html|svg|wasm|json|webmanifest|txt)$/i
/** Below this the headers cost more than the saving. */
const MIN_BYTES = 1024

const walk = async (dir) => {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walk(p)))
    else out.push(p)
  }
  return out
}

const files = await walk(dist)
// stale .br files of a previous build (the build normally empties dist, but be safe)
await Promise.all(files.filter((f) => f.endsWith('.br')).map((f) => unlink(f)))
let raw = 0
let packed = 0
let count = 0
await Promise.all(
  files
    .filter((f) => COMPRESSIBLE.test(f))
    .map(async (f) => {
      const s = await stat(f)
      if (s.size < MIN_BYTES) return
      const body = await readFile(f)
      const out = await br(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 11,
          [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
          [constants.BROTLI_PARAM_MODE]: f.endsWith('.wasm')
            ? constants.BROTLI_MODE_GENERIC
            : constants.BROTLI_MODE_TEXT,
        },
      })
      if (out.byteLength >= body.byteLength * 0.95) return
      await writeFile(`${f}.br`, out)
      raw += body.byteLength
      packed += out.byteLength
      count++
    }),
)
const kb = (n) => `${(n / 1024).toFixed(0)} KB`
console.log(`precompressed ${count} files: ${kb(raw)} → ${kb(packed)} (brotli 11)`)
