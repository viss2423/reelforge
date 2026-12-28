/** Everything a handmade edit asks for at once: prints, sheets, and the clearest cut-outs. */
import { setTimeout as sleep } from 'node:timers/promises'
import { canCutOut, type Asset } from '@reelforge/core'
import { cutsAnything } from '../../ai/matte/models.ts'
import type { Store } from '../../contracts.ts'
import type { JobQueue } from '../../jobs/queue.ts'
import { piecesOf, sheets, type PaperDeps } from './index.ts'

/** Cut-outs a handmade reel has enough with. */
export const ENOUGH_CUT = 10
/** How long they are waited for. */
export const CUTS_WAIT_MS = 15_000

export interface PapersDeps extends PaperDeps {
  store: PaperDeps['store'] & Pick<Store, 'listJobs'>
  queue: Pick<JobQueue, 'enqueue'>
  warn: (err: unknown) => void
  /** How long the cut-outs are waited for, from when they are asked for. */
  waitMs?: number | undefined
}

export const papersFor = async (d: PapersDeps, assetIds: readonly string[]): Promise<Asset[]> => {
  const { store, queue, paths, signal } = d
  const ids = [...new Set(assetIds)]
  const subjects = ids
    .flatMap((id) => store.getAsset(id) ?? [])
    .filter((a) => a.kind === 'image' && !a.paper && canCutOut(a.subject))
    .toSorted((a, b) => b.subject!.confidence - a.subject!.confidence)
  // The clearest of those that are not separated yet, up to as many as the reel needs.
  const missing = cutsAnything(paths)
    ? subjects
        .filter((a) => !a.matte)
        .slice(0, Math.max(0, ENOUGH_CUT - subjects.filter((a) => a.matte).length))
        .map((a) => a.id)
    : []
  const queued = new Set(
    store.listJobs({ active: true }).flatMap((j) => (j.kind === 'matte' ? (j.assetId ?? []) : [])),
  )
  for (const assetId of missing)
    if (!queued.has(assetId))
      queue.enqueue('matte', { assetId, model: 'auto' }, { assetId, priority: 45 })
  const until = Date.now() + (d.waitMs ?? CUTS_WAIT_MS)
  const made = await Promise.allSettled([
    sheets(d),
    ...ids.map(async (id) => {
      const photo = store.getAsset(id)
      if (!photo) return []
      // The print is there at once; the cut-out follows when the subject is separated.
      const first = await piecesOf(d, photo)
      const cutting = (): boolean =>
        missing.includes(id) && !/ready|failed/.test(store.getAsset(id)?.matte?.status ?? '')
      while (cutting() && Date.now() < until && !signal?.aborted) await sleep(150)
      const now = store.getAsset(id)
      return now?.matte?.status === 'ready' ? piecesOf(d, now) : first
    }),
  ])
  // A photo that cannot be read has no paper; the edit then does without.
  for (const m of made) if (m.status === 'rejected' && !signal?.aborted) d.warn(m.reason)
  return made.flatMap((m) => (m.status === 'fulfilled' ? m.value : []))
}
