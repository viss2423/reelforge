/**
 * Item generation. Two producers feed the live pack:
 *
 * - `remixTemplates` (always, no LLM): re-times the best-matching existing templates to the
 *   tempo of today's top sounds, with the sound named in `musicHint`. Deterministic.
 * - `llmGenerate` (when a local LLM is available): fresh caption styles, hook text presets
 *   and templates written against the day's signals, as closed-vocabulary specs compiled by
 *   catalogue.ts.
 *
 * Reel ideas per topic come from the LLM when available, else from a template-based
 * fallback, so the Trending Now screen is never empty.
 */
import {
  displayTitle,
  hashSeed,
  type PackManifest,
  type CaptionStylePreset,
  type TemplatePreset,
  type TextPreset,
} from '@reelforge/core'
import { z } from 'zod'
import { editTempo, genreBpm } from './bpm.ts'
import {
  CaptionSpec,
  LIVE_PACK,
  TemplateSpec,
  TextSpec,
  compileCaption,
  compileTemplate,
  compileText,
  listSchema,
  musicTitle,
  refList,
  resolveRef,
  slugify,
  uniqueId,
  type Catalogue,
} from './catalogue.ts'
import { FORMATS, normalize, topOf } from './extract.ts'
import type { LlmPort } from './llm-port.ts'
import { reelFirst } from './platform-mix.ts'
import { bestMatches } from './rank.ts'
import type { TrendSignal } from './types.ts'
import { platformsOf } from './sources/platforms.ts'

/** Where a generated item came from (shown as "from <trend>" in the UI). */
export interface Origin {
  trend: string
  kind: TrendSignal['kind'] | 'mixed'
}

export interface Generated {
  captionStyles: Array<{ item: CaptionStylePreset; origin: Origin }>
  textPresets: Array<{ item: TextPreset; origin: Origin }>
  templates: Array<{ item: TemplatePreset; origin: Origin }>
  hashtags: string[]
  /** LLM throughput of the run (tokens/s), when used. */
  tokensPerSecond?: number
  errors: string[]
}

export interface Sound {
  title: string
  artist?: string | undefined
  bpm: number
  measured: boolean
  weight: number
  genre?: string | undefined
  key?: string | undefined
  tags?: string[] | undefined
}

/** Top sounds with a tempo (measured, else the genre's typical tempo). */
export const soundsOf = (signals: readonly TrendSignal[], n = 8): Sound[] =>
  topOf(signals, 'sound', n).map((s) => ({
    title: displayTitle(s.text),
    artist: s.meta?.artist,
    bpm: editTempo(
      s.meta?.bpm ?? genreBpm([s.meta?.genre, ...(s.meta?.tags ?? [])].filter(Boolean).join(' ')),
    ),
    measured: s.meta?.bpm !== undefined,
    weight: s.weight,
    ...(s.meta?.genre ? { genre: s.meta.genre } : {}),
    ...(s.meta?.key ? { key: s.meta.key } : {}),
    ...(s.meta?.tags?.length ? { tags: s.meta.tags } : {}),
  }))

/** Score for a fresh item: hot because it is built from what is trending today. */
const freshScore = (weight: number): number => Math.round(85 + 12 * Math.min(1, weight))

/* ------------------------------------------------------------------ remix (no LLM) */

/** Pack vocabulary for common ways to shoot a social format. No calendar terms
 * here: a seasonal colour must not outweigh the actual structure of the edit. */
const FORMAT_TAGS: Readonly<Record<string, readonly string[]>> = {
  'before and after': ['then-and-now', 'comparison', 'transformation'],
  unboxing: ['haul', 'product', 'reveal'],
  recap: ['photo-dump', 'year-in-review', 'montage'],
  skit: ['comedy', 'reaction'],
  vlog: ['day-in-my-life', 'lifestyle'],
  recipe: ['food', 'tutorial'],
  'text overlay': ['text-zoom', 'quote'],
  reveal: ['soft-launch', 'teaser'],
  'lip sync': ['lip-sync', 'comedy'],
}

/** Prefer templates matching the format named in this topic or its source's
 * description. Keep the broader ranking as fallback for unfamiliar formats. */
function formatMatches(
  pool: ReadonlyArray<{ ref: string; item: TemplatePreset }>,
  formats: readonly string[],
) {
  const cues: TrendSignal[] = formats.flatMap((text) => [
    { kind: 'format' as const, text, weight: 1, sources: [] },
    ...(FORMAT_TAGS[text] ?? []).map((tag) => ({
      kind: 'format' as const,
      text: normalize(tag),
      weight: 0.45,
      sources: [],
    })),
  ])
  return cues.length ? bestMatches(pool, cues, 1).find((x) => x.match > 0) : undefined
}

// The roundups describe the action, without supplying cut times. These are original
// beat maps for those actions. Keep the cue tests narrow, e.g. a product comparison
// should not turn into a childhood photo fade just because it contains "before".
const socialCuts = [
  {
    cue: /\bold photo\b.{0,65}\b(?:new|recent|current) (?:one|photo)\b|\bthen (?:and|vs|&) now\b/,
    tag: 'cut-then-now',
    tags: ['then-and-now', 'before-and-after', 'comparison'],
    description: 'Hold the earlier photo, fade into the new one and let it settle.',
    beats: [7, 9],
    bpm: 96,
    transition: { type: 'fade', duration: 750_000 },
  },
  {
    cue: /\bbusiest (?:month|week|day)\b|\bshow (?:the |my )?chaos\b/,
    tag: 'cut-chaos',
    tags: ['montage', 'beat-sync', 'day-in-my-life'],
    description: 'A calm setup gives way to two runs of faster cuts, then a final pause.',
    beats: [6, 3, 2, 1, 1, 3, 2, 1, 1, 4],
    bpm: 128,
  },
  {
    cue: /\bwrapped (?:style|recap)\b|\b(?:year|month) (?:in review|recap)\b|\brecap of (?:my|the|their|your) year\b/,
    tag: 'cut-recap',
    tags: ['recap', 'photo-dump', 'year-in-review'],
    description: 'Start with a glimpse, group the memories in bursts and hold the favourite.',
    beats: [2, 4, 2, 2, 4, 1, 1, 2, 4, 2, 2, 6],
    bpm: 120,
  },
  {
    cue: /\b(?:holiday|weekend|summer|winter|travel) getaways?\b|\b(?:holiday|vacation|travel|trip) (?:recap|diary|dump|vlog)\b/,
    tag: 'cut-travel',
    tags: ['travel', 'vlog', 'montage'],
    description: 'Open wide, cut to details in pairs and dissolve into the destination.',
    beats: [6, 2, 2, 4, 2, 2, 6],
    bpm: 112,
    transition: { type: 'dissolve', duration: 400_000 },
  },
  {
    cue: /\bpunchline\b|\beverybody\b.{0,12}\bexcept me\b/,
    tag: 'cut-punchline',
    tags: ['comedy', 'skit', 'reaction'],
    description: 'A long setup, a quick run through everybody else, then hold the punchline.',
    beats: [8, 2, 1, 1, 2, 8],
    bpm: 110,
  },
  {
    cue: /\bboss vs\b|\bvs new\b|\bworkplace skits?\b/,
    tag: 'cut-two-sides',
    tags: ['skit', 'comedy', 'pov'],
    description: 'Two sides in turn, each answer shorter than the last, and a pause at the end.',
    beats: [6, 5, 4, 3, 2, 2, 6],
    bpm: 100,
  },
  {
    cue: /\bday by day\b|\bvlogmas\b|\bdaily\b.{0,20}\bvlog\b/,
    tag: 'cut-diary',
    tags: ['vlog', 'day-in-my-life', 'lifestyle'],
    description: 'Each day opens on a longer shot with two quick details behind it.',
    beats: [4, 1, 1, 4, 1, 1, 4, 1, 1, 6],
    bpm: 104,
  },
] as const

/** Formats past their date are not offered again under a new name. */
const inSeason =
  (now: Date | undefined) =>
  (t: TemplatePreset): boolean =>
    !now || !t.expiresAt || t.expiresAt >= now.toISOString().slice(0, 10)

/** At most `n` characters, cut between words ("… · Driving Home", not "… for Christma"). */
const clipWords = (s: string, n: number): string =>
  s.length <= n
    ? s
    : s
        .slice(0, n + 1)
        .replace(/\s+\S*$/, '')
        .replace(/[\s·,&-]+$/, '')
        .slice(0, n)

/** Prioritise named formats with an explicit edit. For unfamiliar cues borrow an
 * installed cut pattern. No media, stock text or external effects are imported. */
export function socialTemplates(
  packs: readonly PackManifest[],
  signals: readonly TrendSignal[],
  taken: Set<string>,
  now?: Date,
): TemplatePreset[] {
  const pool = packs
    .filter((m) => m.id !== LIVE_PACK)
    .flatMap((m) =>
      m.templates
        .filter((t) => t.slots.length >= 2 && inSeason(now)(t))
        .map((item) => ({ ref: m.id + '/' + item.id, item })),
    )
  const out: TemplatePreset[] = []
  const seen = new Set<string>()
  const candidates = []
  for (const topic of signals) {
    if (
      topic.kind !== 'topic' ||
      !topic.context ||
      !topic.sources.some((id) => id.endsWith('-roundup'))
    )
      continue
    const cue = normalize(topic.text + ' ' + topic.context)
    candidates.push({ topic, cue, cut: socialCuts.find((c) => c.cue.test(cue)) })
  }
  candidates.sort((a, b) => Number(!!b.cut) - Number(!!a.cut))
  for (const { topic, cue, cut } of candidates) {
    const formats = FORMATS.filter(([, re]) => re.test(cue)).map(([id]) => id)
    const match = cut ? undefined : formatMatches(pool, formats)
    const ref = cut?.tag ?? match?.ref
    if (!ref || seen.has(ref)) continue
    const id = 'social-' + hashSeed(topic.text + '|' + ref).toString(36)
    if (taken.has(id)) continue
    const bpm = cut?.bpm ?? match?.item.musicHint?.bpm ?? 120
    const name = displayTitle(topic.text).slice(0, 60)
    const tags = [
      ...new Set([
        ...formats.map(slugify),
        ...(cut ? [cut.tag, ...cut.tags] : match!.item.tags.filter((tag) => tag !== 'new')),
        ...platformsOf(topic.sources.filter((s) => s.endsWith('-roundup'))),
      ]),
    ]
    out.push({
      id,
      name,
      tags,
      description:
        cut?.description ??
        'Adapted from ' +
          match!.item.name +
          '. ' +
          match!.item.slots.length +
          ' shots at ' +
          bpm +
          ' BPM.',
      trendScore: freshScore(topic.weight),
      fps: match?.item.fps ?? 30,
      slots: cut
        ? cut.beats.map((beats, i) => ({
            kind: cut.tag === 'cut-then-now' ? 'image' : 'any',
            duration: Math.round((beats * 60_000_000) / bpm),
            speed: 1,
            effects: [],
            ...(i === cut.beats.length - 1 && 'transition' in cut
              ? { transitionIn: { ...cut.transition } }
              : {}),
          }))
        : match!.item.slots.map((s) => ({
            kind: s.kind,
            duration: s.duration,
            speed: 1,
            effects: [],
            ...(s.transitionIn ? { transitionIn: { ...s.transitionIn } } : {}),
          })),
      musicHint: { title: 'Any track at ~' + bpm + ' BPM', bpm },
    })
    taken.add(id)
    seen.add(ref)
    if (out.length >= 8) break
  }
  return out
}

/**
 * For each of the top sounds, take the existing template that best matches today's formats
 * and aesthetics, and re-cut it on that sound's beat (same number of beats per slot).
 */
export const remixTemplates = (
  cat: Catalogue,
  signals: readonly TrendSignal[],
  taken: Set<string>,
  count = 3,
  now?: Date,
): Array<{ item: TemplatePreset; origin: Origin }> => {
  const pool = cat.packs.flatMap((m) =>
    m.templates.filter(inSeason(now)).map((item) => ({ ref: `${m.id}/${item.id}`, item })),
  )
  // The songs reels use first; Christmas songs only when there is nothing else.
  const sounds = reelFirst(signals.filter((s) => s.kind === 'sound'))
    .slice(0, count)
    .flatMap((s) => soundsOf([s], 1))
  const style = signals.filter((s) => s.kind === 'format' || s.kind === 'aesthetic')
  const picks = bestMatches(pool, style, count * 2)
  const formats = signals.filter((s) => s.kind === 'format')
  const used = new Set<string>()
  const out: Array<{ item: TemplatePreset; origin: Origin }> = []
  for (const [i, sound] of sounds.entries()) {
    const format = formats[i]?.text
    const direct =
      format &&
      formatMatches(
        pool.filter((t) => !used.has(t.ref)),
        [format],
      )
    const pick = direct || picks.find((t) => !used.has(t.ref)) || picks[0]
    if (!pick) break
    used.add(pick.ref)
    const t = pick.item
    const oldBpm = t.musicHint?.bpm ?? 120
    const beatsPer = t.slots.map((s) => Math.max(1, Math.round((s.duration * oldBpm) / 60_000_000)))
    const beat = 60_000_000 / sound.bpm
    const slots = t.slots.map((s, j) => {
      const duration = Math.round(beatsPer[j]! * beat)
      const slot = { ...s, duration }
      if (s.transitionIn) {
        const prev = Math.round(beatsPer[j - 1]! * beat)
        const d = Math.max(50_000, Math.min(s.transitionIn.duration, duration / 2, prev / 2))
        if (d <= Math.min(duration, prev) / 2)
          slot.transitionIn = { ...s.transitionIn, duration: Math.round(d) }
        else delete slot.transitionIn
      }
      return slot
    })
    const name = clipWords(`${t.name} · ${sound.title}`, 40)
    out.push({
      item: {
        ...t,
        id: uniqueId(`${t.id}-${sound.title}`, taken),
        name,
        description:
          `${t.description || t.name} Re-cut on the beat of "${sound.title}" (${sound.bpm} BPM).`.slice(
            0,
            200,
          ),
        trendScore: freshScore(sound.weight),
        tags: [
          ...new Set([
            ...(direct && format ? [slugify(format)] : []),
            ...t.tags,
            'remix',
            'beat-sync',
          ]),
        ],
        slots,
        musicHint: { title: musicTitle(sound, sound.bpm), bpm: sound.bpm },
      },
      origin: { trend: sound.title, kind: 'sound' },
    })
  }
  return out
}

/* ------------------------------------------------------------------ LLM */

const SYSTEM = `You design content for ReelForge, a 9:16 short-form video editor.
Write ORIGINAL presets inspired by today's trend signals. Never use brand, platform,
creator or song-lyric text in names or sample text. Use only the fonts, refs and values
listed in the prompt. Reply with JSON only, matching the schema.`

/** Compact, prompt-sized description of the day's signals. */
export const signalBrief = (signals: readonly TrendSignal[], sounds: readonly Sound[]): string => {
  const line = (kind: TrendSignal['kind'], n: number) =>
    topOf(signals, kind, n)
      .map((s) => s.text)
      .join(', ') || '(none)'
  return [
    `Formats: ${line('format', 8)}`,
    `Aesthetics/colours: ${line('aesthetic', 8)}`,
    `Caption cues: ${line('caption', 5)}`,
    `Hashtags: ${line('hashtag', 10)}`,
    `Topics: ${line('topic', 10)}`,
    `Sounds: ${sounds.map((s) => `${s.title} (${s.bpm} BPM)`).join('; ') || '(none)'}`,
  ].join('\n')
}

const ask = async <T>(
  llm: LlmPort,
  schema: z.ZodType<{ items: T[] }>,
  jsonSchema: object,
  prompt: string,
  signal: AbortSignal,
  tps: number[],
  maxTokens = 1_800,
): Promise<T[]> => {
  const res = await llm.complete({
    system: SYSTEM,
    prompt,
    schema: jsonSchema,
    maxTokens,
    temperature: 0.8,
    signal,
  })
  tps.push(res.tokensPerSecond)
  const raw = res.json ?? extractJson(res.text)
  const parsed = z.object({ items: z.array(z.unknown()) }).safeParse(raw)
  if (!parsed.success) throw new Error('LLM reply is not {items: [...]}')
  // Keep the valid items of a partly valid reply.
  const ok: T[] = []
  for (const it of parsed.data.items) {
    const one = schema.safeParse({ items: [it] })
    if (one.success) ok.push(...one.data.items)
  }
  return ok
}

/** First JSON object in a free-text reply (models that ignore the schema hint). */
export const extractJson = (text: string): unknown => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
}

const fontList = (cat: Catalogue): string =>
  [...cat.fonts]
    .map(
      ([f, files]) =>
        `${f} (${[...new Set(files.filter((x) => !x.italic).map((x) => x.weight))].join('/')})`,
    )
    .join(', ')

const originFrom = (tags: readonly string[], signals: readonly TrendSignal[]): Origin => {
  const words = ` ${normalize(tags.join(' '))} `
  const hit = signals.find(
    (s) => s.kind !== 'topic' && s.kind !== 'sound' && words.includes(` ${s.text} `),
  )
  return hit ? { trend: hit.text, kind: hit.kind } : { trend: 'today’s trends', kind: 'mixed' }
}

/** Placeholders templates use for the presets written in the same run. */
export const NEW_HOOK = 'new/hook-'
export const NEW_CAPTION = 'new/caption-'

/** `new/hook-2` → the second new preset's live ref (unknown numbers → '', the default). */
export const resolveNewRef = (ref: string, prefix: string, live: readonly string[]): string => {
  if (!ref.startsWith(prefix)) return ref
  const n = Number(ref.slice(prefix.length))
  return (Number.isInteger(n) && live[n - 1]) || ''
}

/** Output cap of one template call (a compact template is ~250–450 tokens). */
const TEMPLATE_TOKENS = 900

/** Distinct trends to build the day's templates for: formats first, then aesthetics, topics. */
export const templateFocuses = (signals: readonly TrendSignal[], n: number): string[] => {
  const out: string[] = []
  for (const kind of ['format', 'aesthetic', 'topic'] as const)
    for (const s of topOf(signals, kind, n))
      if (out.length < n && !out.includes(s.text)) out.push(s.text)
  return out
}

/** The local model sometimes returns a slug, an empty "trend" placeholder
 * or a running count instead of per-shot lengths. Keep usable creative choices. */
function groundSpec(raw: TemplateSpec, focus: string | undefined): TemplateSpec {
  const name = raw.name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
  const text = normalize([name, raw.description, raw.trend, ...raw.tags].join(' '))
  const formats = FORMATS.filter(([, re]) => re.test(text)).map(([id]) => id)
  const format = formats[0] ?? focus
  const generic = /^(?:new |today s |daily )?(?:trend|trending|reel|template|edit|format)s?$/i
  const title = (!name || generic.test(name)) && format ? displayTitle(format) : name || raw.name
  const tags = [
    ...new Set(
      [
        ...formats,
        ...(!formats.length && focus ? [focus] : []),
        ...raw.tags,
        ...(format ? (FORMAT_TAGS[format] ?? []) : []),
      ].map(slugify),
    ),
  ].slice(0, 6)
  const ramp = raw.slots.length >= 4 && raw.slots.every((s, i) => s.beats === i + 1)
  // Allow two longer holds around shorter beats, aiming for a 14 s cut.
  const unit = Math.max(
    1,
    Math.min(8, Math.round((editTempo(raw.bpm) * 0.23) / (raw.slots.length + 2))),
  )
  const slots = ramp
    ? raw.slots.map((s, i) => ({
        ...s,
        beats: i === 0 || i === raw.slots.length - 1 ? 2 * unit : unit,
      }))
    : raw.slots
  return {
    ...raw,
    slots,
    name: title.slice(0, 40),
    tags,
    description:
      raw.description.trim().length > 16
        ? raw.description
        : (
            displayTitle(format ?? title) +
            ' \u00b7 ' +
            slots.length +
            ' shots, ' +
            slots.map((s) => s.beats).join(' / ') +
            ' beats'
          ).slice(0, 160),
    trend: raw.trend && !generic.test(raw.trend) ? raw.trend : (format ?? ''),
  }
}

export interface LlmGenerateOptions {
  llm: LlmPort
  cat: Catalogue
  signals: readonly TrendSignal[]
  taken: Set<string>
  signal: AbortSignal
  counts?: { captions?: number; texts?: number; templates?: number }
}

export const llmGenerate = async (o: LlmGenerateOptions): Promise<Generated> => {
  const { llm, cat, signals, taken, signal } = o
  // Sized for a laptop: ~2/3 of the old token budget (the daily run must stay under ~3 min).
  const counts = { captions: 2, texts: 4, templates: 3, ...o.counts }
  const sounds = soundsOf(signals)
  const brief = signalBrief(signals, sounds)
  const tps: number[] = []
  const out: Generated = {
    captionStyles: [],
    textPresets: [],
    templates: [],
    hashtags: [],
    errors: [],
  }
  const step = async <T>(label: string, fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn()
    } catch (err) {
      if (signal.aborted) throw err
      out.errors.push(`${label}: ${(err as Error).message}`)
      return []
    }
  }

  // Every call is asked at once, the long template calls first: a runtime with parallel
  // slots decodes them together (a serial one simply queues them). The templates do not wait
  // for the new hook presets and caption styles: they pick them by placeholder
  // (`new/hook-2`), mapped to the real ids once those are compiled. (Waiting for them made
  // the hook call + a template call the run's critical path.)
  const newHooks = Array.from({ length: counts.texts }, (_, i) => `${NEW_HOOK}${i + 1}`)
  const newCaptions = Array.from({ length: counts.captions }, (_, i) => `${NEW_CAPTION}${i + 1}`)
  const refsBlock = `Transitions: cut, ${['whip', 'flash', 'glitch', 'spin', 'zoomin', 'fade', 'dissolve', 'slideleft', 'slideup', 'smoothleft', 'circleopen', 'pixelize'].join(', ')}\nEffect refs: ${refList(cat.effects)}\nFilter refs: ${refList(cat.filters)}\nHook preset refs: ${newHooks.join(', ')} (today's new ones); ${refList(cat.textPresets)}\nCaption style refs: ${newCaptions.join(', ')} (today's new ones); ${refList(cat.captionStyles)}`
  // One template per call, each built for a different trend: the distinct focus keeps them as
  // varied as one call writing all of them.
  const focuses = templateFocuses(signals, counts.templates)
  const templatesP = Promise.all(
    Array.from({ length: counts.templates }, (_, i) => {
      const focus = focuses[i]
      return step(`template ${i + 1}`, async () =>
        (
          await ask(
            llm,
            z.object({ items: z.array(TemplateSpec) }),
            listSchema(TemplateSpec, 1),
            `${brief}\n\n${refsBlock}\n\nCreate 1 reel template for today's formats${focus ? `, built for "${focus}"` : ''}. Use a listed sound name and its BPM when one fits (else sound ""). Use a readable name and two useful format tags. Each slot's beats is its own length (1-16), not its position. Mix short cuts with a longer closing shot. Use 4-12 slots, total 8-30 seconds. "trend" names the format/aesthetic/topic it is built for.`,
            signal,
            tps,
            TEMPLATE_TOKENS,
          )
        ).slice(0, 1),
      )
    }),
  )
  const [texts, captions, tags, perCall] = await Promise.all([
    step('text presets', () =>
      ask(
        llm,
        z.object({ items: z.array(TextSpec) }),
        listSchema(TextSpec, counts.texts),
        `${brief}

Fonts: ${fontList(cat)}
AnimationIn refs: ${refList(cat.animations.in)}
AnimationOut refs: ${refList(cat.animations.out)}

Create ${counts.texts} hook text presets: sampleText is a short hook in today's trending phrasing (e.g. formats above), max 6 words.`,
        signal,
        tps,
        1_200,
      ),
    ),
    step('caption styles', () =>
      ask(
        llm,
        z.object({ items: z.array(CaptionSpec) }),
        listSchema(CaptionSpec, counts.captions),
        `${brief}\n\nFonts (family (weights)): ${fontList(cat)}\n\nCreate ${counts.captions} caption styles that fit these trends. Colours are #RRGGBB. Tags: 2-4 lowercase trend words (formats/aesthetics above).`,
        signal,
        tps,
        1_200,
      ),
    ),
    step('hashtags', () =>
      ask(
        llm,
        z.object({ items: z.array(z.string().max(40)) }),
        listSchema(z.string().max(40), 15),
        `${brief}

Suggest 15 hashtags (without #) a creator could add today; mix broad and niche; lowercase; no brand names.`,
        signal,
        tps,
        300,
      ),
    ),
    templatesP,
  ])
  for (const spec of captions.slice(0, counts.captions)) {
    const id = uniqueId(spec.name, taken)
    out.captionStyles.push({
      item: compileCaption(spec, cat, id, freshScore(0.8)),
      origin: originFrom(spec.tags, signals),
    })
  }

  for (const spec of texts.slice(0, counts.texts)) {
    const id = uniqueId(spec.name, taken)
    out.textPresets.push({
      item: compileText(spec, cat, id, freshScore(0.8)),
      origin: originFrom(spec.tags, signals),
    })
  }

  const liveHooks = out.textPresets.map((t) => `${LIVE_PACK}/${t.item.id}`)
  const liveCaptions = out.captionStyles.map((c) => `${LIVE_PACK}/${c.item.id}`)
  const hookRefs = [...liveHooks, ...cat.textPresets]
  const captionRefs = [...liveCaptions, ...cat.captionStyles]
  const templates = perCall.flatMap((items, i) => items.map((item) => groundSpec(item, focuses[i])))
  for (const raw of templates.slice(0, counts.templates)) {
    const spec = {
      ...raw,
      hookPreset: resolveNewRef(raw.hookPreset, NEW_HOOK, liveHooks),
      captionStyle: resolveNewRef(raw.captionStyle, NEW_CAPTION, liveCaptions),
    }
    const sound = sounds.find((s) => normalize(s.title) === normalize(spec.sound))
    const id = uniqueId(spec.name, taken)
    out.templates.push({
      item: compileTemplate(
        spec,
        cat,
        { textPresets: hookRefs, captionStyles: captionRefs },
        id,
        freshScore(sound?.weight ?? 0.7),
        sound,
      ),
      origin: spec.trend
        ? { trend: normalize(spec.trend), kind: 'mixed' }
        : originFrom(spec.tags, signals),
    })
  }

  out.hashtags = [
    ...new Set(tags.map((t) => slugify(t).replaceAll('-', '')).filter((t) => t.length >= 3)),
  ]
  if (tps.length)
    out.tokensPerSecond = Math.round((tps.reduce((a, b) => a + b, 0) / tps.length) * 10) / 10
  return out
}

/* ------------------------------------------------------------------ reel ideas */

/** Output cap of one idea call (a compact idea is ~150–250 tokens). */
const IDEA_TOKENS = 420

export const ReelIdea = z.object({
  topic: z.string().max(80),
  title: z.string().max(60),
  hooks: z.array(z.string().max(80)).min(1).max(3),
  shots: z.array(z.string().max(100)).min(2).max(6),
  caption: z.string().max(220),
  hashtags: z.array(z.string().max(40)).max(8),
  template: z.string(),
})
/**
 * A stored idea: `ai` is true for one the model wrote and false for a template-based one
 * (redone when the model can); missing on ideas stored before the flag existed (unknown, kept).
 */
export type ReelIdea = z.infer<typeof ReelIdea> & { ai?: boolean }

const HOOKS = [
  'POV: you just found out about {t}',
  'Nobody is talking about this part of {t}',
  'Things I wish I knew about {t}',
  'Wait for the end: {t}',
  'Rating every {t} take so you don’t have to',
]

export const matchesSocialTopic = (item: TemplatePreset, topic: string) =>
  item.id.startsWith('social-') &&
  normalize(item.name) === normalize(displayTitle(topic).slice(0, 60))

/** LLM-free ideas: hook formulas + the best-matching template's own structure. */
export const fallbackIdea = (
  topic: string,
  templates: ReadonlyArray<{ ref: string; item: TemplatePreset }>,
  signals: readonly TrendSignal[],
): ReelIdea => {
  const context = signals.find(
    (s) => s.kind === 'topic' && normalize(s.text) === normalize(topic),
  )?.context
  const cue = normalize(topic + ' ' + (context ?? ''))
  const pick =
    templates.find(({ item }) => matchesSocialTopic(item, topic)) ??
    formatMatches(
      templates,
      FORMATS.filter(([, re]) => re.test(cue)).map(([id]) => id),
    ) ??
    bestMatches(
      templates,
      [
        ...signals.filter((s) => s.kind !== 'topic'),
        { kind: 'topic', text: topic, weight: 1, sources: [] },
      ],
      1,
    )[0]
  const t = pick?.item
  let seed = 7
  for (let i = 0; i < topic.length; i++) seed = (seed * 31 + topic.charCodeAt(i)) >>> 0
  const hooks = [0, 1, 2].map((k) => HOOKS[(seed + k) % HOOKS.length]!.replace('{t}', topic))
  // The template's rhythm, not its sample text: "adding to cart:" says nothing about an actor.
  const beats = ['the hook', 'the context', 'the best moment', 'your take']
  const slots = (t?.slots ?? []).slice(0, 5)
  const shots = slots.map(
    (s, i) =>
      `Clip ${i + 1}: ${s.kind === 'image' ? 'photo' : 'video'}, ${i === slots.length - 1 ? 'the payoff' : beats[i]} about ${topic} (${(s.duration / 1e6).toFixed(1)} s)`,
  )
  const tagWords = topic
    .split(' ')
    .filter((w) => w.length > 2)
    .join('')
  return {
    topic,
    title: displayTitle(topic).slice(0, 60),
    hooks,
    shots: shots.length >= 2 ? shots : [`Hook shot about ${topic}`, 'Payoff shot'],
    caption: `${hooks[0]} 👀`,
    hashtags: [...new Set([tagWords, ...topOf(signals, 'hashtag', 4).map((s) => s.text)])]
      .filter(Boolean)
      .slice(0, 6),
    template: pick?.ref ?? '',
    ai: false,
  }
}

/** Ideas for `topics`: one LLM call for all of them, falling back per topic. */
export const reelIdeas = async (o: {
  llm: LlmPort | undefined
  topics: readonly string[]
  templates: ReadonlyArray<{ ref: string; item: TemplatePreset }>
  signals: readonly TrendSignal[]
  signal: AbortSignal
}): Promise<{ ideas: ReelIdea[]; usedLlm: boolean; error?: string }> => {
  const refs = o.templates.map((t) => t.ref)
  /** The LLM idea per topic (index-aligned with `topics`). */
  const fromLlm: Array<ReelIdea | undefined> = []
  const errors: string[] = []
  const llm = o.llm
  if (llm && o.topics.length) {
    // One call per topic: parallel slots decode them together (a one-slot runtime reuses the
    // identical prefix from its prompt cache), and a bad answer only costs that topic.
    const names = new Map(o.templates.map((t) => [t.ref, t.item.name]))
    const contexts = new Map(
      o.signals.flatMap((s) =>
        s.kind === 'topic' && s.context ? [[s.text, s.context] as const] : [],
      ),
    )
    const head = `${signalBrief(o.signals, soundsOf(o.signals))}\n\nTemplate refs (name): ${refList(
      o.templates.slice(0, 30).map((t) => t.ref),
      (ref) => `${ref.slice(ref.indexOf('/') + 1)} (${names.get(ref) ?? ''})`,
    )}\n\nFor each topic write one reel idea: 3 hook lines, a 3-6 step shot list, a caption, up to 8 hashtags (no #) and the best template ref.\nRules: a topic's context line says what it is; build the idea on that. Never invent facts, names, results or events the context does not give. If it is unclear what the topic is, make a reaction or explainer idea about it without claims. Leave out crime, court, death and politics angles; use a light one (a place's food, sport or scenery) instead. Every hook is a full, non-empty line. Hashtags (and any in the caption) must fit this topic; use a trending one only when it does.`
    const answers = await Promise.all(
      o.topics.map(async (topic) => {
        try {
          const res = await llm.complete({
            system: SYSTEM,
            prompt: `${head}\nTopics:\n- ${topic}${contexts.has(topic) ? `\n  context: ${contexts.get(topic)}` : ''}`,
            schema: listSchema(ReelIdea, 1),
            maxTokens: IDEA_TOKENS,
            temperature: 0.7,
            signal: o.signal,
          })
          const raw = res.json ?? extractJson(res.text)
          const items = z.object({ items: z.array(z.unknown()) }).safeParse(raw)
          return (items.success ? items.data.items : []).flatMap((it) => {
            const p = ReelIdea.safeParse(it)
            if (!p.success) return []
            // Blank hook lines are dropped; an idea with none left is not an idea.
            const hooks = p.data.hooks.map((h) => h.trim()).filter((h) => h.length > 1)
            return hooks.length ? [{ ...p.data, hooks }] : []
          })
        } catch (err) {
          if (o.signal.aborted) throw err
          errors.push((err as Error).message)
          return []
        }
      }),
    )
    // Each call answers one topic: its first valid idea is that topic's, whatever it calls it.
    fromLlm.push(...answers.map((a) => a[0]))
  }
  const error = errors.length ? [...new Set(errors)].join('; ') : undefined
  const ideas = o.topics.map((topic, i) => {
    const llmIdea = fromLlm[i]
    const fb = fallbackIdea(topic, o.templates, o.signals)
    if (!llmIdea) return fb
    return {
      ...llmIdea,
      topic,
      ai: true,
      template:
        o.templates.find(({ item }) => matchesSocialTopic(item, topic))?.ref ??
        resolveRef(llmIdea.template, refs) ??
        fb.template,
      hashtags: llmIdea.hashtags.map((h) => h.replace(/^#/, '')),
    }
  })
  return { ideas, usedLlm: fromLlm.some(Boolean), ...(error ? { error } : {}) }
}

/* ------------------------------------------------------------------ micro-run (one call) */

export const MicroSpec = z.object({
  template: TemplateSpec,
  hooks: z.array(z.string().min(2).max(80)).min(1).max(3),
  caption: CaptionSpec,
})
export type MicroSpec = z.infer<typeof MicroSpec>

export interface MicroResult extends Generated {
  hooks: string[]
}

/**
 * An incremental run for one newly Rising trend: a single LLM call returns one template spec,
 * three hooks and one caption style, compiled like the daily run's items.
 */
export const microGenerate = async (o: {
  llm: LlmPort
  cat: Catalogue
  signals: readonly TrendSignal[]
  trend: TrendSignal
  taken: Set<string>
  signal: AbortSignal
}): Promise<MicroResult> => {
  const sounds = soundsOf(o.signals)
  const out: MicroResult = {
    captionStyles: [],
    textPresets: [],
    templates: [],
    hashtags: [],
    errors: [],
    hooks: [],
  }
  const focus =
    o.trend.kind === 'sound'
      ? `the trending sound "${displayTitle(o.trend.text)}"${o.trend.meta?.artist ? ` by ${o.trend.meta.artist}` : ''}`
      : `the rising ${o.trend.kind} "${o.trend.text}"`
  try {
    const res = await o.llm.complete({
      system: SYSTEM,
      prompt: `${signalBrief(o.signals, sounds)}\n\nFonts: ${fontList(o.cat)}\nTransitions: cut, whip, flash, glitch, spin, zoomin, fade, dissolve, slideleft, slideup\nEffect refs: ${refList(o.cat.effects.slice(0, 12))}\nFilter refs: ${refList(o.cat.filters.slice(0, 12))}\nHook preset refs: ${refList(o.cat.textPresets.slice(0, 12))}\n\nRising right now: ${focus}. Write ONE reel template for it (slots are whole beats 1-16, 4-12 slots, 8-30 s), 3 hook lines (max 8 words each) and ONE caption style. "trend" names it.`,
      schema: z.toJSONSchema(MicroSpec, { io: 'input' }),
      maxTokens: 1_400,
      temperature: 0.8,
      signal: o.signal,
    })
    const parsed = MicroSpec.safeParse(res.json ?? extractJson(res.text))
    if (!parsed.success) throw new Error('LLM reply does not match the micro-run schema')
    if (res.tokensPerSecond) out.tokensPerSecond = res.tokensPerSecond
    const spec = parsed.data
    const origin: Origin = { trend: o.trend.text, kind: o.trend.kind }
    const capId = uniqueId(spec.caption.name, o.taken)
    out.captionStyles.push({
      item: compileCaption(spec.caption, o.cat, capId, freshScore(o.trend.weight)),
      origin,
    })
    const sound =
      o.trend.kind === 'sound'
        ? sounds.find((s) => normalize(s.title) === normalize(o.trend.text))
        : sounds.find((s) => normalize(s.title) === normalize(spec.template.sound))
    const grounded = groundSpec(spec.template, o.trend.kind === 'format' ? o.trend.text : undefined)
    const tplId = uniqueId(grounded.name, o.taken)
    const tpl = compileTemplate(
      grounded,
      o.cat,
      { textPresets: o.cat.textPresets, captionStyles: o.cat.captionStyles },
      tplId,
      freshScore(o.trend.weight),
      sound,
    )
    // The caption style written in the same call is the one this template uses.
    tpl.captionStyle = `${LIVE_PACK}/${capId}`
    out.templates.push({ item: tpl, origin })
    out.hooks = spec.hooks
  } catch (err) {
    if (o.signal.aborted) throw err
    out.errors.push(`micro: ${(err as Error).message}`)
  }
  return out
}
