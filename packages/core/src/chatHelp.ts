/**
 * Making the reel chat easy to drive on a phone: suggestion chips that fit the reel as it is
 * now (a photo reel gets "Slower, calmer pacing" and "Add a title…", a reel with a title gets
 * "Move the title to the top"), and one-tap clarifications when a request could mean several
 * things ("make it bigger" on a reel with a title and captions) instead of a wrong guess.
 * Every chip that sends is read by the keyword parser alone (no model round trip).
 */
import { normalizeRequest } from './spelling.ts'
import type { ChatChip, ChatIntent } from './chat.ts'

/** What the chat needs to know about the reel to suggest and to ask. */
export interface ReelFacts {
  /** Main-track clips, of which photos and videos. */
  clips: number
  photos: number
  videos: number
  /** Words of each text clip (titles, hooks), in timeline order. */
  texts: readonly string[]
  captions: boolean
  music: boolean
  /** Videos with sound (speech can be captioned and cut). */
  speech: boolean
}

const chip = (label: string, send?: string): ChatChip => (send ? { label, send } : { label })
const fill = (label: string, text: string): ChatChip => ({ label, fill: text })
const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** Follow-ups that fit right after a turn of these intents. */
const followUps = (last: readonly ChatIntent[]): ChatChip[] => {
  const kinds = new Set(last.map((i) => i.kind))
  const out: ChatChip[] = []
  if (kinds.has('look') || kinds.has('brightness') || kinds.has('captionSize'))
    out.push(chip('More'), chip('Less'))
  return out
}

/**
 * Up to `max` chips for the reel as it is now, the follow-ups of the last turn first. Asks
 * the reel cannot take are left out (no "Bigger captions" without captions, no "Cut to the
 * beat" without music).
 */
export function chatSuggestions(
  f: ReelFacts,
  last: readonly ChatIntent[] = [],
  max = 6,
): ChatChip[] {
  if (!f.clips) return []
  const out: ChatChip[] = [...followUps(last)]
  const title = f.texts.length === 1 ? 'the title' : 'the text'
  if (f.texts.length) {
    out.push(
      chip(`Move ${title} to the top`),
      chip(`Bigger ${f.texts.length === 1 ? 'title' : 'text'}`, 'bigger title'),
    )
  } else out.push(fill('Add a title…', 'add a title saying '))
  if (f.photos && !f.videos) out.push(chip('Slower, calmer pacing'), chip('More energetic'))
  if (f.speech && !f.captions) out.push(chip('Add captions'), chip('Remove silences'))
  if (f.captions) out.push(chip('Bigger captions'), chip('Change the caption style'))
  out.push(f.music ? chip('Cut to the beat') : chip('Add new music'))
  out.push(chip('Make it more cinematic'), chip('Brighter'))
  if (f.clips >= 3) out.push(chip('Put the best shot first'))
  out.push(fill('Text at the end…', 'add text at the end saying '))
  if (f.texts.length) out.push(chip(`Remove ${title}`))
  const seen = new Set<string>()
  return out.filter((c) => !seen.has(c.label) && seen.add(c.label)).slice(0, max)
}

/** A one-tap question instead of a guess. */
export interface ChatClarify {
  text: string
  chips: ChatChip[]
}

/** "Bigger" / "smaller" with nothing named ("make it bigger", "too small"). */
const BARE_SIZE =
  /^ ?(can you |could you |pls |please )?(make (it|that|this|everything) )?(a (bit|little|lot) )?(bigger|larger|smaller|tinier|too (big|small|large|tiny)|increase the size|decrease the size)( please| pls)? ?$/

/**
 * A question when the request could mean several things on this reel, else undefined:
 * - a size ask that names no text ("bigger", "bigger text") on a reel with a title and
 *   captions;
 * - a move or removal of "the text" on a reel with several texts;
 * - a text to add with no words ("add a title");
 * - a text to change with no new words ("change the text it added").
 */
export function chatClarify(
  request: string,
  intents: readonly ChatIntent[],
  f: ReelFacts,
): ChatClarify | undefined {
  const q = ` ${normalizeRequest(request)} `
  const size = intents.find((i) => i.kind === 'captionSize')
  const bare = !intents.length && BARE_SIZE.test(q)
  if (bare || (size && !size.target)) {
    const up = size ? size.amount > 0 : !/smaller|tinier|too (big|large)|decrease/.test(q)
    const word = up ? 'Bigger' : 'Smaller'
    const options: ChatChip[] = []
    if (f.texts.length) options.push(chip(`${word} title`, `${word.toLowerCase()} title`))
    if (f.captions) options.push(chip(`${word} captions`))
    if (options.length > 1 || (bare && options.length))
      return { text: `${word}: which one?`, chips: options }
  }
  if (f.texts.length > 1)
    for (const i of intents) {
      if ((i.kind === 'textMove' && !i.captions) || i.kind === 'removeText') {
        if (i.query || i.all) continue
        const verb = i.kind === 'removeText' ? 'Remove' : 'Move'
        const where = i.kind === 'textMove' ? ` to the ${i.to}` : ''
        const chips = f.texts.slice(0, 4).map((t) => {
          const words = short(t, 40)
          return chip(
            `${verb} “${short(t)}”`,
            `${verb.toLowerCase()} the text “${words.replace(/…$/, '')}”${where}`,
          )
        })
        chips.push(chip(`${verb} all`, `${verb.toLowerCase()} all the text${where}`))
        return { text: `There are ${f.texts.length} texts. Which one?`, chips: chips.slice(0, 6) }
      }
    }
  const edit = intents.find((i) => i.kind === 'editText')
  if (edit && !edit.text.trim()) {
    if (!f.texts.length)
      return {
        text: 'There is no text on the reel yet. What should it say?',
        chips: [fill('Type the words…', 'add text at the start saying ')],
      }
    return {
      text: `What should it say instead of “${short(f.texts[0]!, 40)}”? Type the new words.`,
      chips: [fill('Type the words…', 'change the text to ')],
    }
  }
  const add = intents.find((i) => i.kind === 'addText')
  if (add && !add.text.trim()) {
    const at = add.at ? ` at the ${add.at}` : ''
    return {
      text: `What should the text say? Type the words, e.g. add text “Summer in Lisbon”${at || ' at the start'}.`,
      chips: [
        fill('Type the words…', `add text${at} saying `),
        ...(add.at !== 'end' ? [fill('At the end instead…', 'add text at the end saying ')] : []),
      ],
    }
  }
  return undefined
}
