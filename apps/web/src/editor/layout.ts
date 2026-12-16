/**
 * Editor layout constants shared by the editor shell and the slot components (timeline,
 * tool panels, inspector). See ./README.md for the slot contract.
 */

/**
 * `activePanel` id that opens the media library. On phones it is a bottom sheet; on desktop
 * the library is always visible on the left, so the id only focuses it.
 */
export const MEDIA_PANEL = 'media'

/* Where the preview's option menu (safe zones, crop) renders: off the video, in the top bar. */
let stageSlot: HTMLElement | null = null
const stageSlotListeners = new Set<() => void>()

/** Ref callback for the top bar's slot. */
export const setStageActionsSlot = (el: HTMLElement | null): void => {
  if (el === stageSlot) return
  stageSlot = el
  for (const l of stageSlotListeners) l()
}

/** `useSyncExternalStore` source for the slot (null outside the editor shell). */
export const stageActionsSlot = {
  subscribe: (cb: () => void): (() => void) => {
    stageSlotListeners.add(cb)
    return () => stageSlotListeners.delete(cb)
  },
  get: (): HTMLElement | null => stageSlot,
}

/** Timeline slot height on phones, as a fraction of the viewport height. */
export const MOBILE_TIMELINE_VH = 0.3

/** Maximum chat column width in AI mode on desktop (px). */
export const DESKTOP_CHAT_WIDTH = 420

/** Maximum widths of the desktop side panes (px). */
export const DESKTOP_LIBRARY_WIDTH = 320
export const DESKTOP_INSPECTOR_WIDTH = 340

/** Maximum desktop timeline height (px). The preview takes the remaining height. */
export const DESKTOP_TIMELINE_HEIGHT = 260
