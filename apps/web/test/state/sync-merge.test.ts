/**
 * Edits made here meet edits made elsewhere, at random: nobody's clip is changed by somebody
 * who did not touch it, and an edit that cannot be kept is one Undo away.
 */
import { Project, sec, type Clip } from '@reelforge/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RevisionConflict, type ApiClient } from '@/api/client.ts'
import { createEditorStore } from '@/state/editorStore.ts'
import { createProjectSync, type DraftRecord, type SyncNotice } from '@/state/sync.ts'
import { makeProject, videoClip } from '../fixtures.ts'

const SEEDS = Number(process.env.SEEDS ?? 300)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** Mulberry32: the same edits for the same seed. */
const random = (seed: number) => {
  let a = seed
  return (n: number): number => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n)
  }
}
type Pick = ReturnType<typeof random>

const base = (): Project => {
  const clips = (name: string, n: number) =>
    Array.from({ length: n }, (_, i) =>
      videoClip(sec(i), sec(1), { id: `${name}${i}`, name: `${name}${i}` }),
    )
  return Project.parse({
    ...makeProject({
      tracks: [
        { id: 'main', kind: 'main', clips: clips('A', 4) },
        { id: 'over', kind: 'overlay', clips: clips('B', 2) },
        { id: 'top', kind: 'overlay', clips: clips('C', 1) },
      ],
    }),
    captions: {
      style: { base: {} },
      words: ['one', 'two', 'three'].map((text, i) => ({ text, start: sec(i), end: sec(i + 1) })),
    },
  })
}

/** One edit, as the editor's own recipes make them. */
const edit = (d: Project, pick: Pick, tag: string): void => {
  const track = d.tracks[pick(d.tracks.length)]!
  const at = pick(Math.max(1, track.clips.length))
  const fresh = () => videoClip(0, sec(1), { id: `${tag}-new`, name: tag })
  switch (pick(9)) {
    case 0:
      if (track.clips[at]) track.clips[at].name = tag
      break
    case 1:
      if (track.clips[at]) track.clips[at].duration += 1 + pick(1000)
      break
    case 2:
    case 3:
      track.clips.splice(at, 1)
      break
    case 4:
      track.clips.splice(pick(track.clips.length + 1), 0, ...track.clips.splice(at, 1))
      break
    case 5:
      track.clips.splice(pick(track.clips.length + 1), 0, fresh())
      break
    case 6:
      if (d.tracks.length > 1 && pick(2)) d.tracks.splice(1 + pick(d.tracks.length - 1), 1)
      else
        d.tracks.push({ ...structuredClone(base().tracks[1]!), id: `${tag}-t`, clips: [fresh()] })
      break
    case 7:
      if (pick(2)) d.captions!.words.splice(pick(d.captions!.words.length), 1)
      else if (d.captions!.words[0]) d.captions!.words[0].text = tag
      break
    default:
      d.name = tag
  }
}

const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .toSorted(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, sorted(x)]),
        )
      : v
const text = (v: unknown) => JSON.stringify(sorted(v)) ?? ''
const content = (p: Project) => text({ ...p, revision: 0, updatedAt: '' })
const clipsOf = (p: Project) =>
  new Map(p.tracks.flatMap((t) => t.clips.map((c) => [c.id, c as Clip & Record<string, unknown>])))
const ids = (p: Project, track: string) =>
  p.tracks.find((t) => t.id === track)?.clips.map((c) => c.id)

/** What is wrong with `got`, made of what each side did to `was`. */
const faults = (was: Project, mine: Project, theirs: Project, got: Project): string[] => {
  const out: string[] = []
  const [b, m, s, r] = [clipsOf(was), clipsOf(mine), clipsOf(theirs), clipsOf(got)]
  const all = got.tracks.flatMap((t) => t.clips.map((c) => c.id))
  if (new Set(all).size < all.length) out.push('a clip is there twice')
  for (const id of new Set([...b.keys(), ...m.keys(), ...s.keys(), ...r.keys()])) {
    const [x, y, z, g] = [b.get(id), m.get(id), s.get(id), r.get(id)]
    if (text(x) === text(y)) {
      if (text(g) !== text(z)) out.push(`${id} was not touched here`)
    } else if (!y) {
      if (g) out.push(`${id} was removed here`)
    } else if (!x) {
      if (text(g) !== text(y)) out.push(`${id} was added here`)
    } else if (!g) out.push(`${id} was changed here and is gone`)
    else
      for (const k of new Set([...Object.keys(y), ...Object.keys(g)])) {
        const want = text(y[k]) === text(x[k]) ? z?.[k] : y[k]
        if (text(g[k]) !== text(want)) out.push(`${id}.${k}`)
      }
  }
  for (const { id } of was.tracks)
    if (text(ids(mine, id)) === text(ids(was, id)) && text(ids(got, id)) !== text(ids(theirs, id)))
      out.push(`the order in ${id}`)
  const words = (p: Project) => text(p.captions?.words)
  if (words(got) !== words(words(mine) === words(was) ? theirs : mine)) out.push('the captions')
  if (got.name !== (mine.name === was.name ? theirs : mine).name) out.push('the name')
  return out
}

const meet = async (seed: number, reopened: boolean) => {
  const pick = random(seed)
  const was = base()
  const theirs = structuredClone(was)
  for (let i = 1 + pick(3); i > 0; i--) edit(theirs, pick, `theirs${i}`)
  theirs.revision += 1

  let host = was
  let draft: DraftRecord | undefined
  const notices: SyncNotice[] = []
  const store = createEditorStore()
  const open = () =>
    createProjectSync({
      store,
      api: {
        project: () => Promise.resolve(host),
        saveProject: vi.fn<ApiClient['saveProject']>((_p, revision) =>
          revision === host.revision
            ? Promise.resolve(revision + 1)
            : Promise.reject(new RevisionConflict(host)),
        ),
      },
      deviceId: 'd',
      drafts: {
        get: () => Promise.resolve(draft),
        set: (_, d) => Promise.resolve(void (draft = structuredClone(d))),
        delete: () => Promise.resolve(void (draft = undefined)),
      },
      isOnline: () => true,
      onNotice: (n) => notices.push(n),
      win: undefined,
      doc: undefined,
    })
  store.getState().load(was)
  let sync = open()
  for (let i = 1 + pick(4); i > 0; i--)
    store.getState().dispatch('Edit', (d) => edit(d as Project, pick, `mine${i}`))
  const mine = store.getState().project!
  host = theirs
  if (reopened) {
    sync.dispose()
    store.getState().load(host)
    sync = open()
    await sync.recoverDraft()
  } else await sync.refresh()
  const got = store.getState().project!
  sync.dispose()
  if (!notices.includes('local-discarded'))
    return { kept: true, wrong: faults(was, mine, theirs, got) }
  const wrong = content(got) === content(theirs) ? [] : ['not what the host has']
  store.getState().undo()
  if (content(store.getState().project!) !== content(mine))
    wrong.push('Undo does not bring it back')
  return { kept: false, wrong }
}

it.each([
  ['while it is open', false],
  ['closed in between', true],
])('%s', async (_, reopened) => {
  let kept = 0
  const wrong: string[] = []
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = await meet(seed, reopened)
    if (r.kept) kept++
    if (r.wrong.length) wrong.push(`${seed}: ${r.wrong.join(', ')}`)
  }
  expect(wrong).toEqual([])
  // Not by giving up on everything.
  expect(kept).toBeGreaterThan(SEEDS / 4)
})
