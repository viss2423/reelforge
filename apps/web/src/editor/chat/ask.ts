/**
 * The message the chat is working on, kept on the device until it is done: a reel left in the
 * middle of it gets its answer when it is opened again instead of nothing.
 */
const KEY = 'rf.ask'
const KEEP_MS = 30 * 60_000
/** Once more, not for ever: it may be what closed the app. */
const MAX_TRIES = 2

export interface OpenAsk {
  id: string
  text: string
  at: number
  tries: number
}

const read = (): Record<string, OpenAsk> => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, OpenAsk>
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
const write = (all: Record<string, OpenAsk>): void => {
  try {
    const open = Object.entries(all).filter(([, a]) => Date.now() - a.at < KEEP_MS)
    if (open.length) localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(open)))
    else localStorage.removeItem(KEY)
  } catch {
    // Private windows: it can't be picked up again.
  }
}

export const keepAsk = (projectId: string, id: string, text: string): void => {
  const all = read()
  const before = all[projectId]
  const tries = before?.id === id ? before.tries + 1 : 1
  write({
    ...all,
    [projectId]: { id, text, at: before?.id === id ? before.at : Date.now(), tries },
  })
}
export const dropAsk = (projectId: string): void => {
  const { [projectId]: _, ...rest } = read()
  write(rest)
}
export const openAsk = (projectId: string): OpenAsk | undefined => {
  const a = read()[projectId]
  if (!a || Date.now() - a.at >= KEEP_MS || a.tries >= MAX_TRIES) return undefined
  return a
}
