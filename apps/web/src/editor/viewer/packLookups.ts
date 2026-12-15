/**
 * Where the preview finds what a project refers to: filter LUTs, effects, stickers and text
 * animations of the installed packs (the exporter's `resolve…`, apps/server render/packs.ts).
 * Without them the preview draws the bare footage while the export has the whole look.
 */
import { resolveBuiltinAnimation } from '@reelforge/core'
import { api } from '@/api/index.ts'
import type { Packs } from '@/api/schemas.ts'
import type { PreviewEngineOptions } from '@/preview/index.ts'
import {
  catalog,
  stickerPath,
  type CatalogItem,
  type Section,
  type SectionItem,
} from '../panels/model/catalog.ts'

type Lookups = Required<
  Pick<PreviewEngineOptions, 'resolveAnimation' | 'resolveEffect' | 'resolveLut' | 'resolveSticker'>
>

/** Asked for every layer of every frame: a map per catalogue, not a search. */
const byRef = new WeakMap<object, Map<string, unknown>>()
const find = <S extends Section>(
  packs: Packs | undefined,
  section: S,
  ref: string,
): CatalogItem<SectionItem[S]> | undefined => {
  const list = catalog(packs, section)
  let map = byRef.get(list)
  if (!map) byRef.set(list, (map = new Map(list.map((c) => [c.ref, c]))))
  return map.get(ref) as CatalogItem<SectionItem[S]> | undefined
}

/** `packs` is read on every call, so a pack that arrives later is found too. */
export const packLookups = (packs: () => Packs | undefined): Lookups => ({
  resolveAnimation: (ref) => resolveBuiltinAnimation(ref) ?? find(packs(), 'animations', ref)?.item,
  resolveEffect: (ref) => find(packs(), 'effects', ref)?.item,
  resolveLut: (ref) => {
    const f = find(packs(), 'filters', ref)
    return f && api.packFileUrl(`${f.packId}/${f.item.lut}`)
  },
  resolveSticker: (ref) => {
    const s = find(packs(), 'stickers', ref)
    return s && api.packFileUrl(stickerPath(s))
  },
})
