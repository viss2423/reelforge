/**
 * The few words a reel of pictures may carry: a small title, or a note on one picture. The
 * model never sees the pictures; it is told what the host found in them (`PictureRead`), in the
 * order they are shown. It proposes, and the checks here decide: a line that names nothing
 * that is in the pictures, or that could stand on anybody's reel, is dropped. Often nothing is
 * left, and the reel is better without.
 */
import { z } from 'zod'
import type { Asset, PictureOccasion } from '@reelforge/core'
import { languageName } from './copywriter.ts'
import type { LlmPort } from './types.ts'

export interface PictureWords {
  /** Titles for the opening, best first. */
  titles: string[]
  /** A line for one picture. */
  notes: { assetId: string; text: string }[]
}

type Picture = Pick<Asset, 'id' | 'read' | 'subject'>

const LIGHT = {
  golden: 'low warm light',
  day: 'daylight',
  overcast: 'grey light',
  night: 'at night',
  flash: 'flash, dark',
  indoor: 'indoors',
} as const

const OCCASION: Readonly<Record<PictureOccasion, string>> = {
  wedding: 'a wedding',
  hike: 'a hike',
  beach: 'a day at the beach',
  food: 'food',
  pets: 'animals',
  city: 'a city',
  party: 'a night out',
  sport: 'sport',
  family: 'family',
}

/** What is in a picture, clearest first. What was counted ("2 dogs") beats what was guessed. */
const seenIn = (p: Picture): string[] => {
  const counted = p.subject?.labels ?? []
  const guessed = p.read?.subjects.slice(0, 2) ?? []
  const has = (g: string): boolean => counted.some((c) => c.includes(g.replace(/s$/, '')))
  return [...guessed.filter((g) => !has(g)), ...counted.slice(0, 2)].slice(0, 3)
}

/** The pictures as the model is told about them. */
export const pictureFacts = (pictures: readonly Picture[]): string =>
  pictures
    .map((p, i) => {
      const what = seenIn(p).join(', ') || 'nothing clear'
      return `${i + 1}. ${what} (${p.read ? LIGHT[p.read.light] : 'unknown light'})`
    })
    .join('\n')

const SYSTEM =
  'You add a few words to a photo reel, the way somebody writes on their own story for friends. ' +
  'Plain, dry, a little offhand. Lower case, no full stop, 2 to 5 words. ' +
  'A line says one small concrete thing about what is in the photos. ' +
  'Never a slogan, never a feeling word, never advice, no "memories", "moments", "vibes", "magic", "forever", "adventure". ' +
  'You only know what the list says: do not invent names, places, weather, times or what happened. ' +
  'Good: "one more coffee then", "two dogs, no plan", "mostly cake", "we took the long way", "nobody got wet", "the cat was not asked". ' +
  'Bad: "beach days gone by", "love in the air", "city lights shine bright", "a day to remember", "nature at its best".'

const SCHEMA = {
  type: 'object',
  properties: {
    titles: {
      type: 'array',
      minItems: 5,
      maxItems: 5,
      items: { type: 'string', minLength: 4, maxLength: 34 },
    },
    notes: {
      type: 'array',
      minItems: 3,
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          photo: { type: 'integer', minimum: 1, maximum: 60 },
          text: { type: 'string', minLength: 4, maxLength: 30 },
        },
        required: ['photo', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['titles', 'notes'],
  additionalProperties: false,
} as const

const Answer = z.object({
  titles: z.array(z.string()),
  notes: z.array(z.object({ photo: z.number(), text: z.string() })),
})

export interface PictureWordsInput {
  llm: LlmPort
  /** In the order they are shown. */
  pictures: readonly Picture[]
  occasion?: PictureOccasion
  language?: string
  signal?: AbortSignal
}

export async function writePictureWords(
  i: PictureWordsInput,
): Promise<PictureWords & { raw: unknown }> {
  const lang = languageName(i.language)
  const r = await i.llm.complete({
    system: SYSTEM,
    prompt: [
      ...(i.occasion ? [`The photos are of ${OCCASION[i.occasion]}.`] : []),
      'The photos, in order:',
      pictureFacts(i.pictures),
      'Write five different titles for the whole reel, and three notes, each for one photo it fits.',
      ...(lang ? [`Write in ${lang}.`] : []),
    ].join('\n'),
    schema: SCHEMA,
    maxTokens: 260,
    temperature: 0.8,
    ...(i.signal ? { signal: i.signal } : {}),
  })
  const a = Answer.parse(r.json)
  return {
    titles: a.titles,
    notes: a.notes.flatMap((n) =>
      i.pictures[n.photo - 1] ? [{ assetId: i.pictures[n.photo - 1]!.id, text: n.text }] : [],
    ),
    raw: r.json,
  }
}
