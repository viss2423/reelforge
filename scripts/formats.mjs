#!/usr/bin/env node
/**
 * Writes the trending edit formats (scripts/lib-packs/formats.mjs) into the monthly trend
 * pack as templates: existing templates with the same id are replaced in place, new ones are
 * appended. Idempotent. Then run `node scripts/build-packs.mjs --generate` for thumbnails.
 *
 *   node scripts/formats.mjs [--pack trending-2026-11]
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { FORMATS, compileFormat } from './lib-packs/formats.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { values } = parseArgs({ options: { pack: { type: 'string', default: 'trending-2026-11' } } })
const file = path.join(ROOT, 'packs', values.pack, 'pack.json')
const manifest = JSON.parse(await readFile(file, 'utf8'))
const byId = new Map(manifest.templates.map((t, i) => [t.id, i]))
let added = 0
for (const f of FORMATS) {
  const tpl = compileFormat(f)
  const at = byId.get(tpl.id)
  if (at === undefined) {
    manifest.templates.push(tpl)
    added++
  } else
    manifest.templates[at] = {
      ...tpl,
      ...(manifest.templates[at].thumb ? { thumb: manifest.templates[at].thumb } : {}),
    }
}
await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`)
process.stdout.write(`${values.pack}: ${FORMATS.length} formats (${added} new)\n`)
