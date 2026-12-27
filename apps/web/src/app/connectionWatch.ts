/**
 * Offers the Connection check when something is wrong, instead of leaving the user with a
 * half-working app:
 * - once, shortly after this device paired (a quick check runs silently and speaks up only
 *   when it found a real problem: untrusted certificate, wrong address, host unreachable);
 * - when API requests keep failing without any answer, or the live connection keeps failing
 *   to open.
 * At most one offer every few minutes, never on the check screen itself.
 *
 * While the computer installs an update nothing is wrong: a word about it when it takes longer
 * than a moment, gone by itself.
 */
import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { api, events, type EventSocket, type SocketState } from '@/api/index.ts'
import { dismissToast, toast } from '@/components/Toast.tsx'
import { keepLostPictures } from './lostPictures.ts'
import { setNotice } from './notice.ts'

export const CHECK_PATH = '/connection'
const AFTER_PAIR_KEY = 'rf.checkAfterPair'
/** Consecutive requests with no answer at all before offering the check. */
export const API_FAILURES = 3
/** Consecutive socket connects that never opened. */
export const SOCKET_FAILURES = 4
export const OFFER_INTERVAL_MS = 5 * 60_000
/** Most updates are through before anybody would read about them. */
export const UPDATE_QUIET_MS = 4_000

/** Called after pairing with a code: the first launch runs a quick check. */
export const markPaired = (): void => {
  try {
    localStorage.setItem(AFTER_PAIR_KEY, '1')
  } catch {
    // Storage disabled: no post-pairing check.
  }
}

const takePairedFlag = (): boolean => {
  try {
    const set = localStorage.getItem(AFTER_PAIR_KEY) === '1'
    if (set) localStorage.removeItem(AFTER_PAIR_KEY)
    return set
  } catch {
    return false
  }
}

/**
 * Failure counters (pure state machine; the component wires it to the app). `offer` is
 * called when a threshold is crossed.
 */
export class FailureWatch {
  #api = 0
  #socket = 0
  #socketState: SocketState = 'idle'
  #lastOffer = Number.NEGATIVE_INFINITY
  readonly #offer: (reason: 'api' | 'socket') => void
  readonly #now: () => number

  constructor(offer: (reason: 'api' | 'socket') => void, now: () => number = Date.now) {
    this.#offer = offer
    this.#now = now
  }

  api(ok: boolean): void {
    if (ok) {
      this.#api = 0
      return
    }
    if (++this.#api >= API_FAILURES) this.#maybeOffer('api')
  }

  socket(state: SocketState): void {
    const prev = this.#socketState
    this.#socketState = state
    if (state === 'open') this.#socket = 0
    else if (state === 'closed' && prev === 'connecting' && ++this.#socket >= SOCKET_FAILURES)
      this.#maybeOffer('socket')
  }

  #maybeOffer(reason: 'api' | 'socket'): void {
    // Offline is its own, obvious, problem.
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (this.#now() - this.#lastOffer < OFFER_INTERVAL_MS) return
    this.#lastOffer = this.#now()
    this.#api = 0
    this.#socket = 0
    this.#offer(reason)
  }
}

/** "Updating" while the computer changes to its next version. Returns how to stop. */
export const tellUpdate = (socket: Pick<EventSocket, 'updating' | 'onState'> = events) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let shown: number | undefined
  const end = () => {
    clearTimeout(timer)
    timer = undefined
    if (shown !== undefined) dismissToast(shown)
    shown = undefined
  }
  const look = () => {
    if (!socket.updating) return end()
    shown ??= toast('Updating', {
      description: 'Back in a moment. You can go on.',
      duration: 0,
    })
    timer = setTimeout(look, 1_000)
  }
  const off = socket.onState(() => {
    if (!socket.updating) end()
    else timer ??= setTimeout(look, UPDATE_QUIET_MS)
  })
  return () => {
    off()
    end()
  }
}

/** Mounted with the signed-in app (RequireAuth). Renders nothing. */
export function ConnectionWatch() {
  const navigate = useNavigate()

  useEffect(() => {
    const open = () => void navigate(CHECK_PATH)
    const shown = new Set<number>()
    const watch = new FailureWatch(() => {
      if (location.pathname === CHECK_PATH) return
      shown.add(
        toast("Can't reach your computer", {
          tone: 'error',
          duration: 15_000,
          description: 'Trying again.',
          action: { label: 'Check', onClick: open },
        }),
      )
    })
    const back = () => {
      for (const id of shown) dismissToast(id)
      shown.clear()
    }
    api.onNetwork = (ok) => {
      if (ok) back()
      if (ok || !events.updating) watch.api(ok)
    }
    const offState = events.onState((s) => {
      if (s === 'open') back()
      if (!events.updating) watch.socket(s)
    })
    const offUpdate = tellUpdate()
    const offPictures = keepLostPictures()

    // The flag is taken when the timer fires, so a remount (StrictMode) doesn't lose it.
    const ctrl = new AbortController()
    const afterPair = async () => {
      if (!takePairedFlag()) return
      const [{ blockingProblems, runConnectionCheck }, { browserCheckEnv }] = await Promise.all([
        import('@/lib/connectionCheck.ts'),
        import('./connectionEnv.ts'),
      ])
      const report = await runConnectionCheck(browserCheckEnv(), { pings: 3 })
      const problems = blockingProblems(report.results)
      if (ctrl.signal.aborted || problems.length === 0 || location.pathname === CHECK_PATH) return
      setNotice({
        title: 'This device is not fully set up',
        description: problems[0]!.summary,
        action: { label: 'Fix', onClick: open },
      })
    }
    const timer = setTimeout(() => void afterPair().catch(() => undefined), 2_000)

    return () => {
      ctrl.abort()
      clearTimeout(timer)
      api.onNetwork = undefined
      offState()
      offUpdate()
      offPictures()
    }
  }, [navigate])

  return null
}
