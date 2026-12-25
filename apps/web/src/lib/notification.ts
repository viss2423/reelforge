/**
 * The worker's side of a notification: what is shown, and where a tap leads. (Safari 18.4 and
 * later show the same message by themselves and never ask this.)
 */
const OPEN = 'OPEN'
/** An app that was asleep needs a moment to wake up. */
const WAKE_MS = 3_000

export interface Shown {
  title: string
  options: { body?: string; tag?: string; icon: string; data: { path: string } }
}

/** Something is always shown: Safari takes the permission away for a push that shows nothing. */
export const toNotification = (text: string | undefined, origin: string): Shown => {
  let n: Record<string, unknown> = {}
  try {
    const data = JSON.parse(text ?? '') as { notification?: Record<string, unknown> } | null
    n = data?.notification ?? {}
  } catch {
    // The title below then.
  }
  let path = '/'
  try {
    const u = new URL(typeof n.navigate === 'string' ? n.navigate : '/', origin)
    if (u.origin === origin) path = u.pathname
  } catch {
    // Home.
  }
  return {
    title: typeof n.title === 'string' && n.title ? n.title : 'ReelForge',
    options: {
      ...(typeof n.body === 'string' ? { body: n.body } : {}),
      ...(typeof n.tag === 'string' ? { tag: n.tag } : {}),
      icon: '/icons/icon-192.png',
      data: { path },
    },
  }
}

/** The parts of a WindowClient that are used (the page's types do not have it). */
interface Win {
  readonly url: string
  readonly visibilityState: DocumentVisibilityState
  focus(): Promise<unknown>
  navigate(url: string): Promise<unknown>
  postMessage(message: unknown, transfer: Transferable[]): void
}
interface Wins {
  matchAll(o: { type: 'window'; includeUncontrolled: true }): Promise<readonly Win[]>
  openWindow(url: string): Promise<unknown>
}

const asked = (w: Win, path: string, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const end = (ok: boolean) => {
      clearTimeout(timer)
      port1.close()
      resolve(ok)
    }
    const timer = setTimeout(() => end(false), ms)
    port1.onmessage = () => end(true)
    w.postMessage({ type: OPEN, path }, [port2])
  })

/** Goes there in the app that is open (without a reload: it may be sending photos), or opens it. */
export const openFromNotification = async (
  windows: Wins,
  path: string,
  wakeMs = WAKE_MS,
): Promise<void> => {
  const all = await windows.matchAll({ type: 'window', includeUncontrolled: true })
  const there = all.find((w) => new URL(w.url).pathname === path)
  const w = there ?? all.find((x) => x.visibilityState === 'visible') ?? all[0]
  if (!w) return void (await windows.openWindow(path))
  await w.focus().catch(() => undefined)
  if (there || (await asked(w, path, wakeMs))) return
  await w.navigate(path).catch(() => windows.openWindow(path))
}

/** The page's side of it. Returns the stop. */
export const onOpenFromNotification = (go: (path: string) => void): (() => void) => {
  const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker
  const heard = (e: MessageEvent) => {
    const { type, path } = (e.data ?? {}) as { type?: string; path?: string }
    if (type !== OPEN || !path) return
    e.ports[0]?.postMessage(true)
    go(path)
  }
  sw?.addEventListener('message', heard)
  return () => sw?.removeEventListener('message', heard)
}
