/**
 * The back gesture closes what is open before it leaves the page. Each open sheet, dialog or
 * docked panel has one history entry of its own (same URL, `rfLayer` in its state), so going
 * back from it only closes the layer.
 *
 * A layer closed any other way leaves its entry behind: `history.back()` is asynchronous and
 * could undo a navigation that follows the close. The next layer reuses the entry, and going
 * back over a left-behind one goes on to the page before it.
 */
import { useEffect, useRef } from 'react'

interface Layer {
  /** Closes the layer; absent while it may not be closed (a request is running). */
  close: { current: (() => void) | undefined }
}

const layers: Layer[] = []
/** Layer entries between the page's own entry and where the history is now. */
let depth = 0

const stateNow = (): { rfLayer?: number; key?: string } =>
  (history.state as { rfLayer?: number; key?: string } | null) ?? {}

const pushEntry = (): void => {
  depth = (stateNow().rfLayer ?? 0) + 1
  history.pushState({ ...stateNow(), rfLayer: depth }, '')
}

/**
 * Handles going back over layer entries before the router sees it: call once, with a way to
 * read the key of the router's current location.
 */
export const installBack = (locationKey: () => string): (() => void) => {
  depth = stateNow().rfLayer ?? 0
  const onPop = (e: PopStateEvent) => {
    const to = stateNow()
    const from = depth
    depth = to.rfLayer ?? 0
    // Another page of the app: the router's business.
    if ((to.key ?? 'default') !== locationKey()) return
    if (depth === from) return
    e.stopImmediatePropagation()
    if (depth > from) return
    const top = layers.at(-1)
    if (!top) {
      history.back()
      return
    }
    if (top.close.current) top.close.current()
    else pushEntry()
  }
  addEventListener('popstate', onPop, { capture: true })
  return () => removeEventListener('popstate', onPop, { capture: true })
}

/** While `open`, going back calls `onClose` (undefined: it may not be closed now). */
export const useBackCloses = (open: boolean, onClose: (() => void) | undefined): void => {
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => {
    if (!open) return
    const layer: Layer = { close }
    layers.push(layer)
    if (layers.length > (stateNow().rfLayer ?? 0)) pushEntry()
    return () => {
      layers.splice(layers.indexOf(layer), 1)
    }
  }, [open])
}
