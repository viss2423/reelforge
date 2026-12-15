/** The editor preview must find what the export finds: filters, effects, stickers, animations. */
import { PackManifest } from '@reelforge/core'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { Packs } from '@/api/schemas.ts'
import { catalog } from '@/editor/panels/model/catalog.ts'
import { packLookups } from '@/editor/viewer/packLookups.ts'

const manifest = PackManifest.parse(
  JSON.parse(readFileSync(path.resolve('../../packs/essentials/pack.json'), 'utf8')),
)
const packs = { manifests: [manifest], index: { fonts: [] } } as unknown as Packs

it('resolves every filter, effect, sticker and animation of a pack', () => {
  const l = packLookups(() => packs)
  for (const f of catalog(packs, 'filters')) expect(l.resolveLut(f.ref)).toContain(f.item.lut)
  for (const e of catalog(packs, 'effects')) expect(l.resolveEffect(e.ref)).toBe(e.item)
  for (const s of catalog(packs, 'stickers')) expect(l.resolveSticker(s.ref)).toContain(s.item.file)
  for (const a of catalog(packs, 'animations')) expect(l.resolveAnimation(a.ref)).toBe(a.item)
  expect(catalog(packs, 'filters').length).toBeGreaterThan(0)
  expect(catalog(packs, 'effects').length).toBeGreaterThan(0)
  expect(l.resolveAnimation('builtin/pop')).toBeDefined()
})

it('finds a pack that arrives after the preview started', () => {
  let now: Packs | undefined
  const l = packLookups(() => now)
  const ref = catalog(packs, 'filters')[0]!.ref
  expect(l.resolveLut(ref)).toBeUndefined()
  now = packs
  expect(l.resolveLut(ref)).toBeDefined()
})
