/**
 * The chat's side of the director: what the host model is told (the whole reel, the earlier
 * turns, the names in the trend packs), how its answer is read back, and the trend-pack
 * lookups its steps need while they run.
 */
import {
  clipTargets,
  describeReel,
  musicBed,
  readSteps,
  reelLength,
  textClips,
  transitionOf,
  type Asset,
  type ChatMessage,
  type EditStep,
  type PlainReel,
  type Project,
  type StepWorld,
} from '@reelforge/core'
import type { Packs } from '@/api/schemas.ts'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { projectOf, type FlowContext } from '../panels/ai/flows.ts'
import { hookPreset } from '../panels/ai/llmtools.ts'
import { mainMediaClips } from '../panels/model/draft.ts'
import { runJobs, type JobDeps } from '../panels/ai/jobs.ts'
import { catalog, type Section } from '../panels/model/catalog.ts'
import { applyTextPreset } from '../panels/model/edits.ts'
import { applyCaptionStyle } from '../panels/model/transcript.ts'

/** The longest message the chat takes. */
export const MAX_MESSAGE = 2000
const TURNS = 6
/** The host allows 45 s to load the model and 150 s to plan; a person can stop it earlier. */
const TIMEOUT_MS = 200_000

export interface DirectedPlan {
  think: string
  steps: EditStep[]
  reply: string
  cannot: string
}

/** The last turns as the model reads them: what was asked and what it did. */
export const historyOf = (
  messages: readonly ChatMessage[],
  turns = TURNS,
): { you: string; did: string }[] => {
  const out: { you: string; did: string }[] = []
  for (const [i, m] of messages.entries()) {
    const next = messages[i + 1]
    if (m.role !== 'user' || next?.role !== 'assistant') continue
    const changes = next.changes?.length ? ` [${next.changes.slice(0, 8).join('; ')}]` : ''
    const did = next.error && !next.changes?.length ? `nothing: ${next.text}` : next.text
    out.push({
      you: m.text.slice(0, 600),
      did: `${did}${changes}${next.undone ? ' (they undid this)' : ''}`.slice(0, 600),
    })
  }
  return out.slice(-turns)
}

/** Steps after which a clip's number may mean another clip. */
const RENUMBERS =
  /^(remove|keep|keep_matching|order|swap|move|reverse_order|shuffle|best_first|duplicate|auto_edit|undo|redo|revert)$/

/**
 * What "it" and "the one before it" mean: the one clip the last turn was about. Counted here,
 * because a small model gets the neighbour wrong.
 */
export const lastClip = (messages: readonly ChatMessage[], count: number): number | undefined => {
  const m = messages.findLast((x) => x.role === 'assistant')
  if (!m || m.undone || m.error) return undefined
  const steps = (m.intents ?? []).flatMap((i) => {
    const step = (i as { kind?: string; step?: EditStep }).step
    return step ? [step] : []
  })
  if (!steps.length || steps.length !== m.intents?.length) return undefined
  if (steps.some((s) => RENUMBERS.test(s.do))) return undefined
  const about = new Set(steps.flatMap((s) => s.clips ?? []))
  if (about.size !== 1) return undefined
  const at = [...about][0]!
  const n = at < 0 ? count + at + 1 : at
  return n < 1 || n > count ? undefined : n
}
export const lastClipNote = (messages: readonly ChatMessage[], count: number): string => {
  const n = lastClip(messages, count)
  if (!n) return ''
  return [
    `The last message was about clip ${n}, so "it" is clip ${n}`,
    ...(n > 1 ? [`"the one before it" is clip ${n - 1}`] : []),
    ...(n < count ? [`"the one after it" is clip ${n + 1}`] : []),
  ].join(', ')
}

const packNames = (packs: Packs | undefined, section: Section): string[] =>
  catalog(packs, section)
    .slice(0, 40)
    .map((c) => c.item.name.slice(0, 60))

/** Asks the host model for a plan. Throws when it does not answer. */
export const askDirector = async (
  request: string,
  messages: readonly ChatMessage[],
  packs: Packs | undefined,
  jobs: JobDeps,
  ctx: FlowContext,
  store: EditorStoreApi = editorStore,
): Promise<DirectedPlan> => {
  const p = projectOf(store)
  const history = historyOf(messages)
  const [job] = await runJobs(
    jobs,
    [
      {
        kind: 'assistant',
        projectId: p.id,
        payload: {
          mode: 'direct',
          request: request.slice(0, MAX_MESSAGE),
          reel: [
            describeReel(p, store.getState().assets, store.getState().selection.clipIds),
            lastClipNote(messages, mainMediaClips(p).length),
          ]
            .filter(Boolean)
            .join('\n')
            .slice(0, 9000),
          ...(history.length ? { history } : {}),
          ...(packs
            ? {
                filters: packNames(packs, 'filters'),
                effects: packNames(packs, 'effects'),
                captionStyles: packNames(packs, 'captionStyles'),
              }
            : {}),
        },
      },
    ],
    {
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      onProgress: (v) => ctx.report(0.05 + 0.15 * v, 'Planning the edit'),
    },
  )
  const r = (job?.result ?? {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  return {
    think: str(r.think),
    steps: readSteps(r.steps),
    reply: str(r.reply),
    cannot: str(r.cannot),
  }
}

/** The pack item a name means: the same name, else one that shares its words. */
const named = <S extends Section>(packs: Packs | undefined, section: S, name: string) => {
  const items = catalog(packs, section)
  const n = name.trim().toLowerCase()
  const exact = items.find((c) => c.item.name.toLowerCase() === n || c.item.id === n)
  if (exact) return exact
  const words = n.split(/[^a-z0-9]+/).filter((w) => w.length > 2)
  let best: (typeof items)[number] | undefined
  let top = 0
  for (const c of items) {
    const own = `${c.item.name} ${c.item.id}`.toLowerCase()
    const tags = c.item.tags.join(' ').toLowerCase()
    const score = words.reduce((s, w) => s + (own.includes(w) ? 2 : tags.includes(w) ? 1 : 0), 0)
    if (score > top) {
      top = score
      best = c
    }
  }
  return best
}

/** The reel as the plain-request reader needs it (core plain.ts). */
export const plainReel = (
  p: Project,
  assets: Readonly<Record<string, Asset>>,
  messages: readonly ChatMessage[] = [],
): PlainReel => {
  const bed = musicBed(p)
  const it = lastClip(messages, mainMediaClips(p).length)
  return {
    ...(it ? { it } : {}),
    seconds: reelLength(p) / 1_000_000,
    clips: mainMediaClips(p).map((c) => {
      const a = assets[c.assetId]
      return {
        type: c.type === 'image' ? ('image' as const) : ('video' as const),
        seconds: c.duration / 1_000_000,
        words: [a?.name ?? c.name ?? '', ...(a?.subject?.labels ?? [])]
          .join(' ')
          .toLowerCase()
          .replace(/\.[a-z0-9]{2,5}\b/g, ' ')
          .split(/[^\p{L}]+/u)
          // "IMG", "DSC", "copy": what a camera or a phone calls every file.
          .filter(
            (w) =>
              w.length > 2 &&
              !/^(img|dsc|dcim|pxl|vid|mov|copy|image|photo|video|whatsapp|screenshot|edited)$/.test(
                w,
              ),
          ),
      }
    }),
    texts: textClips(p).map((t) => t.text),
    music: !!bed,
    ...(bed ? { musicVolume: bed.audio.volume } : {}),
    captions: !!p.captions?.words.length,
  }
}

/** What the steps of one turn need: the clips as they are now and the packs by name. */
export const stepWorld = (
  p: Project,
  packs: Packs | undefined,
  store: EditorStoreApi = editorStore,
): StepWorld => {
  const ref = (section: 'filters' | 'effects') => (name: string) => {
    const c = named(packs, section, name)
    return c ? { ref: c.ref, name: c.item.name } : undefined
  }
  return {
    assets: store.getState().assets,
    targets: clipTargets(p),
    pinned: new Set(),
    filter: ref('filters'),
    effect: ref('effects'),
    transition: (name) => transitionOf(name) ?? named(packs, 'transitions', name)?.item.type,
    sticker: (name) => {
      const c = named(packs, 'stickers', name)
      return c ? { ref: c.ref, name: c.item.name } : undefined
    },
    captionStyle: (d, name) => {
      const c = named(packs, 'captionStyles', name)
      if (!c) return undefined
      applyCaptionStyle(d, c.item.style, c.ref)
      return c.item.name
    },
    dressText: (d, clip, opening) => {
      const presets = catalog(packs, 'textPresets')
      const look = opening
        ? hookPreset(packs)
        : (presets.find((c) => c.item.tags.includes('title')) ?? presets[0])
      if (look) applyTextPreset(d, clip.id, look.item, look.ref)
    },
  }
}
