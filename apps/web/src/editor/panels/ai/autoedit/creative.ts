import {
  adaptSlots,
  footageOf,
  suggestRecipes,
  applyConcept,
  reelOfParts,
  hashSeed,
  makeConcepts,
  RECIPE_REF,
  titleOf,
  dateOf,
  recipeTemplate,
  type Asset,
  type AutoEditPlan,
  type Concept,
  type ConceptId,
  type ConceptRequest,
  type ReelRead,
  type TemplatePreset,
  type TrendRecipe,
} from '@reelforge/core'
import { sequence, type Footage } from './visual.ts'
import { referenceTemplate, type ReferenceTiming } from './reference.ts'
import { listTemplates, LIVE_PACK } from '../../../../lib/packs.ts'
import { platformLabel } from '../../../../lib/trends.ts'
import type { AutoEditOptions, AutoEditVariant } from './flow.ts'

export function montageOf(t?: TemplatePreset) {
  return (['then-now', 'recap', 'chaos', 'travel'] as const).find((id) =>
    t?.tags.includes('cut-' + id),
  )
}
export function trendSource(t?: TemplatePreset) {
  if (!t?.id.startsWith('social-')) return undefined
  return t.tags.includes('instagram')
    ? 'Instagram'
    : t.tags.includes('tiktok')
      ? 'TikTok'
      : undefined
}
const ideas = [
  {
    id: 'strip',
    name: 'Film strip',
    description:
      'Layer the previous and next shots around the centre frame, then cut back to full screen.',
  },
  {
    id: 'loop',
    name: 'Match loop',
    description: 'Follow colour and framing, then return to a shot that echoes the opening.',
  },
  {
    id: 'drop',
    name: 'Beat reveal',
    description:
      'Build tension with shorter cuts and land the standout shot on a rise in the music.',
  },
  {
    id: 'wrap',
    name: 'Loop the opening',
    description:
      'Use the last beat to start the opening camera move, so playback flows across the repeat.',
  },
  {
    id: 'story',
    name: 'Story cut',
    description: 'Follow the selected moments in order, with the original rhythm.',
  },
  {
    id: 'reveal',
    name: 'Save the reveal',
    description: 'Build up in quick cuts and hold the strongest shot for last.',
  },
  {
    id: 'contrast',
    name: 'Change perspective',
    description: 'Cut between wide views and details, then settle on the last shot.',
  },
  {
    id: 'rush',
    name: 'Cold open',
    description: 'Lead with a standout shot, pause, then accelerate.',
  },
]

/** Ideas taken from what the pictures show (core's reel/concept.ts). */
const conceptIdeas: Readonly<Record<ConceptId, { name: string; description: string }>> = {
  chapters: {
    name: 'Chapters',
    description: 'What happened, in the order it happens, with time for the best moment.',
  },
  daylight: {
    name: 'Day to night',
    description: 'The light goes down picture by picture and the shots get longer.',
  },
  colours: { name: 'Colour run', description: 'One colour hands over to the next, on the beat.' },
  closer: {
    name: 'Closer',
    description: 'From the whole place to the smallest detail, then back out.',
  },
  match: {
    name: 'Same spot',
    description: 'The subject stays in one place while everything around it changes.',
  },
  pulse: { name: 'Hold and burst', description: 'Long calm shots, broken by quick ones.' },
  collage: {
    name: 'Handmade',
    description: 'Your photos cut out, torn and laid down on paper, frame by frame.',
  },
}

const routes = {
  landscape: { cue: 'travel landscape', mood: 'cinematic', label: 'Outdoor scenery' },
  city: { cue: 'travel city', mood: 'upbeat', label: 'City scenes' },
  food: { cue: 'food', mood: 'lofi', label: 'Food and drink' },
  sport: { cue: 'sport workout', mood: 'energetic', label: 'Sport and fitness' },
  concert: { cue: 'concert party', mood: 'energetic', label: 'Live music' },
  pets: { cue: 'animals pets', mood: 'upbeat', label: 'Pets' },
} as const

/** A single poster is weak evidence. Require two different assets and
 * a strict majority of the whole set, including unclassified uploads. */
export function footageRoute(media: Asset[]) {
  const unique = [...new Map(media.map((a) => [a.id, a])).values()]
  if (unique.length < 2) return undefined
  for (const [key, route] of Object.entries(routes)) {
    const votes = unique.filter((a) => a.sceneHint === key).length
    if (votes > unique.length / 2) return route
  }
  const vistas = unique.filter((a) => a.sceneHint === 'landscape' || a.sceneHint === 'city')
  if (vistas.length > unique.length / 2)
    return { ...routes.landscape, label: 'City and outdoor views' }
  return undefined
}

type TimedHint = { assetId: string; start: number; sceneHint?: NonNullable<Asset['sceneHint']> }

export interface CreativeChoices {
  shots?: readonly TimedHint[]
  context?: ReturnType<typeof footageRoute>
  frames?: Footage
  /** What the pictures show, and the ideas that suit them, best first. */
  reel?: ReelRead
  concepts?: readonly Concept[]
  /** How a title is set that says what is in the pictures; absent: none is added. */
  titles?: Omit<NonNullable<AutoEditPlan['hookText']>, 'text'>
  /** They may be in words, which are English; a date is written as it is on this device. */
  english?: boolean
  sourceOrder?: string[]
  preserveOrder?: boolean
  alternatives?: string[]
  /** `from`: where a trend was seen and when, for the ones that say so. */
  templates: { ref: string; name: string; preset: TemplatePreset; from?: string }[]
  ideas: { id: string; name: string; description: string }[]
  templateRef: string
  ideaId: string
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2)

export function chooseCut(
  o: AutoEditOptions,
  sources: Asset[],
  seed: number,
  bpm: number,
  shots?: readonly TimedHint[],
): CreativeChoices {
  // Rank formats against the selected shots, including changes within a
  // single recording. These temporary keys never become timeline IDs.
  const media = shots
    ? sources.flatMap((a) => {
        const picks = shots.filter((m) => m.assetId === a.id)
        // A long recording can have many distinct views even if the scene
        // classifier abstained. Never repeat a single poster's vote.
        if (!picks.some((m) => m.sceneHint) && !(sources.length <= 2 && picks.length > 1))
          return [a]
        return picks.map((m) => ({
          ...a,
          id: a.id + ':' + m.start,
          sceneHint: m.sceneHint ?? 'other',
        }))
      })
    : sources
  const context =
    o.topic?.trim() || o.trendHook || o.templateRef || o.reference ? undefined : footageRoute(media)
  const tags = new Set(
    words(
      [o.topic, context?.cue, o.vibe, ...media.flatMap((a) => a.subject?.labels ?? [])].join(' '),
    ),
  )
  const subject = [...tags].join(' ')
  const photos = media.filter((a) => a.kind === 'image').length
  const count = Math.max(1, media.length)
  const templates = listTemplates(o.packs)
    .filter((e) => e.duration > 0)
    .map((e) => {
      const t = e.template
      const n = t.slots.length
      const kinds = t.slots.filter((s) => s.kind === 'image').length / n
      const video = t.slots.filter((s) => s.kind === 'video').length / n
      const mismatch = Math.max(0, kinds - photos / count, video - (count - photos) / count)
      const matches = new Set(words([t.name, ...t.tags].join(' ')).filter((w) => tags.has(w))).size
      const fit = Math.min(n, count) / Math.max(n, count)
      const tempo = t.musicHint?.bpm
      // Fresh seasonal and niche formats only win when the footage supports them.
      const cue = [t.name, ...t.tags].join(' ').toLowerCase()
      const offTopic = [
        /holiday|christmas|festive|snowman|xmas|winter/,
        /recipe|cook|food|kitchen|pizza|cake/,
        /workout|gym|fitness/,
        /unbox|product|review/,
        /chatgpt/,
        /spotify/,
        /duolingo/,
        /strava/,
        /wedding|bride|groom/,
        /makeup|beauty|skincare/,
      ].some((re) => re.test(cue.replace(/year.in.review/g, '')) && !re.test(subject))
      const formatFit =
        photos === count && /recap|photo.dump|travel|montage/.test(cue)
          ? 2
          : photos === count && /skit|dialogue|comedy|reaction/.test(cue)
            ? -6
            : 0
      // Specific roundup formats beat generic remixes only when the material fits.
      const mode = montageOf(t)
      const travel =
        /travel|trip|vacation|coast|beach|city|landscape|mountain|holiday|getaway/.test(subject)
      const ordered = /recipe|tutorial|steps|chronolog|skit|dialogue/.test(subject)
      const energy = /chaos|fast|busy|workout|rush|hype|sport|party/.test(subject)
      const priority = ordered
        ? -12
        : mode === 'then-now'
          ? photos === 2 && count === 2
            ? 16
            : -28
          : mode === 'travel'
            ? travel && count >= 3
              ? 19
              : -20
            : mode === 'chaos'
              ? count < 4
                ? -16
                : energy
                  ? 17
                  : photos < count && o.target <= 15
                    ? 10
                    : 2
              : mode === 'recap'
                ? count >= 3
                  ? 9
                  : -12
                : 0
      const score =
        (mode ? priority : 0) +
        formatFit +
        (offTopic && !(mode === 'travel' && travel) ? -12 : 0) +
        (/^trend$|^untitled$/i.test(t.name) ? -9 : 0) +
        (e.packId === LIVE_PACK ? 4 : 0) +
        (t.tags.some((tag) => tag === 'instagram' || tag === 'tiktok') ? 2.5 : 0) +
        (e.fresh ? 1 : 0) +
        matches * 4 +
        fit * 4 -
        mismatch * 8 +
        t.trendScore / 100 +
        (tempo ? Math.max(0, 2 - Math.abs(tempo - bpm) / 15) : 0) +
        (new Set(t.slots.map((s) => s.duration)).size > 1 ? 1 : 0) +
        (hashSeed(seed + '|' + e.ref) >>> 0) / 4294967296
      return { ref: e.ref, name: t.name, preset: t, score, compatible: !!mode && priority > 0 }
    })
    .toSorted((a, b) => b.score - a.score)
  const chosen =
    templates.find((t) => t.ref === o.templateRef) ??
    (o.templateRef === 'none' ? undefined : templates[0])
  // With a confident subject in a photo set, place it at the template's focal point.
  // Explicit template choices and narrative footage keep the supplied sequence.
  let ideaId = 'story'
  if (
    chosen &&
    !montageOf(chosen.preset) &&
    !o.templateRef &&
    photos === count &&
    count >= 3 &&
    media.some((a) => (a.subject?.confidence ?? 0) >= 0.65)
  ) {
    const ds = chosen.preset.slots.map((s) => s.duration)
    const avg = chosen.preset.slots.reduce((sum, s) => sum + s.duration, 0) / ds.length
    if (ds.at(-1)! > 1.2 * avg) ideaId = 'reveal'
    else if (ds[0]! < avg * 0.8) ideaId = 'rush'
    else if (media.every((a) => a.subject)) ideaId = 'contrast'
  }
  return {
    ...(context ? { context } : {}),
    templates,
    ...(!o.templateRef && !o.reference && chosen?.compatible && !o.trendHook
      ? { alternatives: templates.filter((t) => t.compatible).map((t) => t.ref) }
      : {}),
    preserveOrder:
      !!o.templateRef ||
      /chronolog|in order|before|after|tutorial|step.by.step/i.test(o.topic ?? '') ||
      /chronolog|\b(in|same|this|my|the) order\b/i.test(o.words ?? ''),
    ...(shots ? { shots } : {}),
    sourceOrder: sources.map((a) => a.id),
    ideas: ideas.filter(
      (i) =>
        (i.id !== 'strip' || (sources.length >= 3 && o.target >= 3)) &&
        (i.id !== 'wrap' || (photos === count && count >= 3 && o.target / count >= 0.9)) &&
        ((i.id !== 'drop' && i.id !== 'loop') || count >= 3),
    ),
    templateRef: chosen?.ref ?? 'none',
    ideaId,
  }
}

/** The best idea for these pictures leads; the trending formats stay a tap away. */
export function withConcepts(
  choices: CreativeChoices,
  reel: ReelRead,
  request: ConceptRequest,
): CreativeChoices {
  if (choices.preserveOrder) return choices
  const concepts = makeConcepts(reel, request)
  if (!concepts.length) return choices
  return {
    ...choices,
    reel,
    concepts,
    ideas: [...concepts.map(({ id }) => ({ id, ...conceptIdeas[id] })), ...choices.ideas],
    templateRef: 'none',
    ideaId: concepts[0]!.id,
  }
}

/** The idea in use, when it comes from the pictures themselves. */
export const activeConcept = (c: CreativeChoices): Concept | undefined =>
  c.templateRef === 'none' ? c.concepts?.find((x) => x.id === c.ideaId) : undefined

export function withReference(
  choices: CreativeChoices,
  reference?: ReferenceTiming,
): CreativeChoices {
  if (!reference) return choices
  const entry = referenceTemplate(reference)
  return {
    ...choices,
    context: undefined,
    preserveOrder: true,
    templateRef: entry.ref,
    ideaId: 'story',
    templates: [entry, ...choices.templates.filter((t) => t.ref !== entry.ref)],
  }
}

/** Only cut to a live format when the photos themselves support it. Avoid following
 * a trend edit with another, even when the roundup changed its name. */
export function trendForPhotos(
  recipes: readonly TrendRecipe[],
  photos: Asset[],
  options: AutoEditOptions,
  history: readonly string[],
): TrendRecipe | undefined {
  if (
    options.had?.length ||
    history.slice(0, 2).includes('trend') ||
    photos.length < 4 ||
    options.target / photos.length > 2.5 ||
    photos.some((a) => a.kind !== 'image' || !a.read?.seen || a.read.subjects[0] === 'screen')
  )
    return undefined
  const matches = suggestRecipes(recipes, photos.map(footageOf), {
    now: Date.now(),
    length: options.target,
    vibe: options.vibe,
    topic: [options.words, options.topic].filter(Boolean).join(' '),
  })
  // Chat can suggest a looser match. Automatic choices need stronger evidence.
  return matches.find((p) => p.fit >= 0.65 && p.score >= 0.6)?.recipe
}

/** The choices with a trend picked: its cut, made for this many shots. */
export function withRecipe(
  choices: CreativeChoices,
  recipe: TrendRecipe | undefined,
  count: number,
): CreativeChoices {
  if (!recipe) return choices
  const ref = RECIPE_REF + recipe.id
  const seen = recipe.evidence.at(-1)!
  const date = new Date(seen.date).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
  const entry = {
    ref,
    name: recipe.name,
    preset: recipeTemplate(recipe, count),
    from: `${recipe.platforms.map(platformLabel).join(', ')} · ${seen.source}, ${date}`,
  }
  return {
    ...choices,
    context: undefined,
    preserveOrder: recipe.suits.ordered,
    templateRef: ref,
    ideaId: 'story',
    templates: [entry, ...choices.templates.filter((t) => t.ref !== ref)],
  }
}

export const selectedPreset = (c: CreativeChoices) =>
  c.templates.find((t) => t.ref === c.templateRef)?.preset

/** Send only structural cues to the ranker. Pack copy never becomes an instruction. */
export function rankBrief(vibe: string, t?: TemplatePreset): string {
  if (!t || t.slots.length < 2) return vibe
  const format = [t.name, ...t.tags].join(' ').toLowerCase()
  if (/then.and.now|before.and.after/.test(format))
    return (vibe + ', preserve chronology, setup then visual transformation').slice(0, 80)
  if (/reaction|skit/.test(format))
    return (vibe + ', establish the setup, cut to response, hold the reaction').slice(0, 80)
  if (/recap|photo.dump/.test(format))
    return (vibe + ', lead with a highlight, alternate detail and action, end wide').slice(0, 80)
  const ds = t.slots.map((s) => s.duration)
  const avg = ds.reduce((sum, d) => sum + d, 0) / ds.length
  const opening = ds[0]! < avg ? 'quick hook' : 'establish scene'
  const finish = ds.at(-1)! > avg ? 'save strongest reveal for last' : 'finish on action'
  return `${vibe}, ${ds.length} shots, ${opening}, ${finish}`.slice(0, 80)
}

/** Order in which "Try another" goes through the structures. */
const ROTATION = ['drop', 'loop', 'reveal', 'strip', 'contrast', 'rush']

/** A differently built cut of the same shots; undefined when their order is the creator's. */
export function nextIdea(c: CreativeChoices): string | undefined {
  if (c.preserveOrder) return undefined
  const usable = [...(c.concepts ?? []).map((x) => x.id), ...ROTATION].filter((id) =>
    c.ideas.some((i) => i.id === id),
  )
  const next = usable[(usable.indexOf(c.ideaId) + 1) % usable.length]
  return next === c.ideaId ? undefined : next
}

/**
 * "Make it more creative" is a new idea, not the best one once more: the best this reel has not
 * had yet (`had`, newest first) nor the reel before it (`before`), and when it had them all the
 * one from longest ago. Of those it has not had, one that looks like none of them (`form`): under
 * another name the same wall of pictures is the same reel to whoever watches it.
 */
export function freshIdea(
  c: CreativeChoices,
  had: readonly string[],
  before?: string,
  form: (id: string) => string = (id) => id,
): CreativeChoices {
  if (c.preserveOrder || !had.length) return c
  const ids = [...(c.concepts ?? []).map((x) => x.id), ...(c.concepts ? [] : ROTATION)].filter(
    (id) => c.ideas.some((i) => i.id === id),
  )
  const forms = [...had, ...(before ? [before] : [])].map(form)
  /** How many reels ago it looked like that. */
  const ago = (id: string): number => {
    const at = forms.indexOf(form(id))
    return at < 0 ? forms.length : at
  }
  const fresh = ids.filter((id) => !had.includes(id)).toSorted((a, b) => ago(b) - ago(a))
  const ideaId =
    fresh.find((id) => id !== before) ??
    fresh[0] ??
    ids.toSorted((a, b) => had.indexOf(b) - had.indexOf(a)).find((id) => id !== before)
  return ideaId ? { ...c, ideaId } : c
}

/** Longest a closing or standout shot is held in a cut of several shots. */
const MAX_HOLD = 3_200_000
/** The opening of a dense photo dump has to be seen before the rush. */
const OPENING_MIN = 600_000
const DENSE = 450_000

/** Keeps one shot from freezing the reel and the opening from flashing by. */
function balance<T extends { duration: number }>(slots: readonly T[], target: number): T[] {
  const n = slots.length
  if (n < 4) return [...slots]
  const longest = Math.max(MAX_HOLD, (1.4 * target) / n)
  const opening = Math.min(OPENING_MIN, (2.5 * target) / n)
  const mean = slots.reduce((sum, s) => sum + s.duration, 0) / n
  // Several shots a second leave no room for a wide range: the short ones would strobe.
  const dense = target / n < DENSE
  let out = slots.map((s) => (dense ? Math.sqrt(mean * s.duration) : s.duration))
  // Every trim hands its time to the other shots, so settle it in a few rounds.
  for (let round = 0; round < 5; round++) {
    const scale = target / out.reduce((sum, d) => sum + d, 0)
    out = out.map((d, i) => Math.max(i ? 1 : opening / scale, Math.min(longest / scale, d)))
  }
  return slots.map((s, i) => ({ ...s, duration: Math.max(1, Math.round(out[i]!)) }))
}

/** A format whose shots are all about as long has no rhythm to keep. */
const isEven = (slots: readonly { duration: number }[]): boolean => {
  const mean = slots.reduce((sum, s) => sum + s.duration, 0) / slots.length
  const spread = slots.reduce((sum, s) => sum + (s.duration - mean) ** 2, 0) / slots.length
  return Math.sqrt(spread) < mean * 0.25
}

/** Short-short-long phrases between a brisk opening and a calm last shot. */
const accented = <T extends { duration: number }>(slots: readonly T[]): T[] =>
  slots.map((s, i) => ({
    ...s,
    duration: s.duration * (i === slots.length - 1 ? 1.4 : [1, 0.65, 0.65, 1.45][i % 4]!),
  }))

function shotWeight(id: string, index: number, x: number, hero: boolean): number {
  switch (id) {
    case 'wrap':
      return x === 1 ? 1.15 : index === 0 ? 0.82 : 1
    case 'loop':
      return index === 0 || x === 1 ? 0.88 : 1 + 0.28 * Math.sin(2 * Math.PI * x)
    case 'drop':
      // Only the standout shot holds; what follows is quick again and lands calmly.
      return hero ? 2.5 : x === 1 ? 1.3 : x < 0.6 ? 1.15 - 0.8 * x : 0.62
    case 'reveal':
      return x === 1 ? 2.4 : 1.15 - 0.65 * x
    case 'rush':
      return index === 0 ? 0.72 : 1.85 - 1.4 * x
    default:
      return x === 1 ? 1.35 : index % 2 ? 0.65 : 1.25
  }
}
type Moment = AutoEditPlan['moments'][number]

/** The opening has to be on screen this long for a title. */
const TITLE_LEAST = 900_000

/** The plan with a small title about these pictures, where there is one to give. */
const titled = (given: AutoEditPlan, concept: Concept, c: CreativeChoices): AutoEditPlan => {
  const opening = given.creative?.template?.slots[0]?.duration ?? 0
  if (!c.titles) return given
  // Its form may say what is seen too, in the same language.
  const { creative } = given
  const plan = creative?.signature
    ? {
        ...given,
        creative: { ...creative, signature: { ...creative.signature, words: !!c.english } },
      }
    : given
  // Over quick cuts it stands still while the pictures go by behind it.
  if (opening < TITLE_LEAST && !creative?.signature?.fast) return plan
  const saying = (x: Concept): string | undefined =>
    titleOf(
      c.reel!,
      x.shots.map((s) => s.assetId),
    )
  const own = c.english ? saying(concept) : undefined
  // Another idea does not come with the same words.
  const said = c.concepts!.slice(0, c.concepts!.indexOf(concept)).some((x) => saying(x) === own)
  // With nothing to say about them, the days of a trip: as one writes them on an album.
  const text = own && !said ? own : dateOf(c.reel!, navigator.language)
  return text ? { ...plan, hookText: { ...c.titles, text, onOpening: true } } : plan
}

/** Always work from the ranked take, so switching back restores the original order. */
export function shapeVariant(
  given: AutoEditVariant,
  c: CreativeChoices,
  assets: Record<string, Asset>,
): AutoEditVariant {
  // The title of the idea before goes with it.
  const { hookText: _title, ...untitled } = given.plan
  const v = c.titles ? { ...given, plan: untitled } : given
  const original = v.originalMoments ?? v.plan.moments
  if (!v.plan.creative || v.plan.captions) return v
  const concept = activeConcept(c)
  // A recording shown twice is two pictures to the idea, and one asset to the timeline.
  const parts = concept && c.reel && reelOfParts(original, assets)
  const told =
    parts && applyConcept({ ...v.plan, moments: parts.moments }, concept, c.reel!, parts.assets)
  if (told) {
    const moments = told.moments.map((m) => ({ ...m, assetId: parts.assetOf(m.assetId) }))
    return { ...v, originalMoments: original, plan: titled({ ...told, moments }, concept, c) }
  }
  const creative = { ...v.plan.creative }
  const preset = selectedPreset(c)
  const trend = c.templateRef.startsWith(RECIPE_REF)
  if (preset) creative.template = trend ? { ...preset, joins: true } : preset
  else delete creative.template
  // An idea that cannot be used with this template or these moments: just the story.
  const id = c.concepts?.some((x) => x.id === c.ideaId) ? 'story' : c.ideaId
  const mode = id === 'strip' ? 'recap' : montageOf(preset)
  if (mode) creative.montage = mode
  else delete creative.montage
  delete creative.revealAt
  delete creative.wrapOpening
  if (trend) creative.idea = 'trend'
  else delete creative.idea
  if (id === 'strip' && !creative.template)
    creative.template = {
      slots: original.map((_, i) => ({ duration: i % 2 ? 1_500_000 : 1_000_000 })),
    }
  if (
    id === 'wrap' ||
    (trend &&
      id === 'story' &&
      preset?.tags.includes('loop') &&
      c.ideas.some((i) => i.id === 'wrap'))
  )
    creative.wrapOpening = true
  const directed = id === 'loop' || id === 'drop' || id === 'wrap'
  const moments = directed
    ? sequence(original, c.frames ?? {}, assets, id === 'drop', id !== 'wrap')
    : [...original]
  if (id === 'drop' && moments.length >= 3)
    creative.revealAt = Math.min(moments.length - 2, Math.round((moments.length - 1) * 0.6))
  if (id === 'story' && (mode === 'then-now' || c.preserveOrder) && c.sourceOrder) {
    const order = c.sourceOrder
    moments.sort((a, b) => order.indexOf(a.assetId) - order.indexOf(b.assetId) || a.start - b.start)
  }
  if (
    id === 'story' &&
    !c.preserveOrder &&
    mode === 'recap' &&
    !c.shots &&
    c.frames &&
    moments.length >= 3
  ) {
    // Let the strongest frame close the recap after a run of colour matches.
    const [hero, ...others] = sequence(original, c.frames, assets, false, false)
    moments.splice(0, moments.length, ...others, hero!)
  }
  if (id === 'story' && mode === 'travel' && c.context && !c.preserveOrder && moments.length >= 3) {
    // Keep detail shots inside the journey. Reserve two different vistas
    // for the opening and the landing, retaining all intermediate material.
    const wide = moments
      .filter((m) => {
        const shot = c.shots?.find((s) => s.assetId === m.assetId && s.start === m.start)
        return ['city', 'landscape'].includes(shot?.sceneHint ?? assets[m.assetId]?.sceneHint ?? '')
      })
      .toSorted((a, b) => (b.score ?? 0) - (a.score ?? 0))
    const last = wide[0]
    const first = wide.find((m) => m.assetId !== last?.assetId) ?? wide[1]
    if (first && last)
      moments.splice(
        0,
        moments.length,
        first,
        ...moments.filter((m) => m !== first && m !== last),
        last,
      )
  }
  // A trend is cut for exactly these shots already.
  if (id === 'story' && preset && !mode && !trend && !c.preserveOrder && moments.length >= 4) {
    const slots = adaptSlots(preset.slots, moments.length)
    creative.template = {
      ...creative.template,
      slots: balance(isEven(slots) ? accented(slots) : slots, creative.target ?? 30_000_000),
    }
  }
  if (id !== 'story' && id !== 'strip' && moments.length > 1) {
    const strength = (m: Moment) => m.score ?? assets[m.assetId]?.subject?.confidence ?? 0
    const area = (m: Moment) => {
      const a = assets[m.assetId]
      return a?.subject ? a.subject.w * a.subject.h : (a?.height ?? 1) / (a?.width || 1)
    }
    if (id === 'contrast') {
      const sorted = moments.toSorted((a, b) => area(a) - area(b))
      for (let i = 0; i < sorted.length; i++)
        moments[i] = sorted[i % 2 === 0 ? i / 2 : sorted.length - (i + 1) / 2]!
    } else if (!directed) {
      const best = moments.reduce((a, b) => (strength(b) > strength(a) ? b : a))
      moments.splice(moments.indexOf(best), 1)
      if (id === 'rush') moments.unshift(best)
      else moments.push(best)
    }
    // Retain the template accents and vary how much time the viewer gets at each end.
    const base: { duration: number }[] =
      preset && preset.slots.length > 1
        ? adaptSlots(preset.slots, moments.length)
        : Array.from({ length: moments.length }, () => ({ duration: 1_000_000 }))
    const mean = base.reduce((n, s) => n + s.duration, 0) / base.length
    creative.template = {
      ...creative.template,
      slots: balance(
        base.map((slot, i) => {
          const x = i / (base.length - 1)
          const weight = shotWeight(id, i, x, i === creative.revealAt)
          return {
            ...slot,
            duration: Math.max(
              1,
              Math.round(
                (directed
                  ? mean * Math.sqrt(Math.min(1.85, Math.max(0.3, slot.duration / mean)))
                  : slot.duration) * weight,
              ),
            ),
          }
        }),
        creative.target ?? 30_000_000,
      ),
    }
  }
  return { ...v, originalMoments: original, plan: { ...v.plan, moments, creative } }
}
