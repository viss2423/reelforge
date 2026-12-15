/**
 * Learning log hooks: the reel chat and the Ask-to-edit bar report requests they could not
 * do (not understood, or undone right after they ran) to the host (`POST /api/assist/log`),
 * so the corpus and the prompts can learn from what creators actually type. Fire and
 * forget: a failed call (offline, an older host without the endpoint) never reaches the
 * chat. Only the request text, intent names, outcome and reader are sent.
 */
import { intentToRaw, type ChatIntent, type ChatMessage } from '@reelforge/core'
import { api } from '@/api/index.ts'
import type { AssistLogInput } from '@/api/schemas.ts'

export type Ranker = AssistLogInput['ranker']

/** A turn undone within this long (or before the next request) counts as a miss. */
export const UNDO_WINDOW_MS = 60_000

/** Longest request text sent (the host's limit). */
const MAX_REQUEST = 300

/** Sends one entry; never throws, never waits. */
export const learnRequest = (entry: AssistLogInput): void => {
  const request = entry.request.trim().slice(0, MAX_REQUEST)
  if (!request) return
  try {
    void api
      .logAssist({ ...entry, request, intents: entry.intents.slice(0, 10) })
      .catch(() => undefined)
  } catch {
    // Best effort only.
  }
}

/** Raw intent names (`cinematic`, `remove_clip`, `captions`…) of stored or live intents. */
export const intentNames = (intents: readonly unknown[] | undefined): string[] =>
  (intents ?? [])
    .map((i) => {
      const intent = i as ChatIntent
      return intent.kind === 'do' ? intent.step.do : intentToRaw(intent).intent
    })
    .filter((n): n is string => typeof n === 'string' && n.length > 0)
    .map((n) => n.slice(0, 40))

/** Who read each chat turn of this session (turn id → reader). */
const readers = new Map<string, Ranker>()

/** Remembers which reader produced an applied chat turn (for a later undo). */
export const rememberReader = (turn: ChatMessage, ranker: Ranker): ChatMessage => {
  readers.set(turn.id, ranker)
  return turn
}

/**
 * Logs chat turns undone right after they ran: within `UNDO_WINDOW_MS`, or before any
 * newer request (`laterAllowed` user messages may follow the turn: the "undo that" request
 * itself). Older turns reverted by "start over" are not misses.
 */
export const learnUndone = (
  turns: readonly ChatMessage[],
  messages: readonly ChatMessage[],
  laterAllowed: number,
  now = Date.now(),
): void => {
  for (const turn of turns) {
    const at = messages.findIndex((m) => m.id === turn.id)
    if (at < 0) continue
    const later = messages.slice(at + 1).filter((m) => m.role === 'user').length
    const age = now - Date.parse(turn.createdAt)
    if (later > laterAllowed && !(age >= 0 && age <= UNDO_WINDOW_MS)) continue
    const request =
      messages.slice(0, at).findLast((m) => m.role === 'user')?.text ??
      turn.label?.replace(/^Chat: /, '')
    if (!request) continue
    learnRequest({
      surface: 'chat',
      request,
      intents: intentNames(turn.intents),
      outcome: 'undone',
      ranker: readers.get(turn.id) ?? 'keywords',
    })
  }
}
