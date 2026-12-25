/**
 * The page is being taken away (closed, reloaded, another address). Its requests are broken off
 * then, and what waits for them would carry on without the answer in the moment that is left:
 * an edit would be finished and saved without its song.
 */
let leaving = false
let timer: ReturnType<typeof setTimeout> | undefined

const set = (on: boolean): void => {
  clearTimeout(timer)
  leaving = on
}

/** Not there on the host, which runs this code too and does not go away. */
const page = (globalThis as { window?: EventTarget }).window
if (page) {
  // Before the requests are broken off; the page can still stay (a download, a refusal).
  page.addEventListener('beforeunload', () => {
    set(true)
    timer = setTimeout(() => (leaving = false), 3000)
  })
  page.addEventListener('pagehide', () => set(true))
  page.addEventListener('pageshow', () => set(false))
}

export const isLeaving = (): boolean => leaving

/** Resolves once the page stays after all: true when it had been about to go. */
export const untilStays = async (signal: AbortSignal): Promise<boolean> => {
  if (!leaving) return false
  while (leaving) {
    // oxlint-disable-next-line no-await-in-loop -- waits
    await new Promise((r) => setTimeout(r, 200))
    signal.throwIfAborted()
  }
  return true
}
