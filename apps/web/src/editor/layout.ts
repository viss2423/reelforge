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

/* ---------------------------------------------------------------- phones, portrait */

/*
 * The picture is the product: everything around it is sized from what the picture must keep.
 * With nothing open it is at least 60 % of the screen's width, with a docked panel at least
 * 45 %. The rows below are the fixed heights (px) those sums use; the same numbers are the
 * Tailwind classes h-11 (header, transport) and h-13 (tool rail).
 */
export const PHONE = { header: 44, transport: 44, stage: 12, rail: 52 } as const
/** Height of a 9:16 picture as a fraction of the screen's width. */
const pictureHeight = (share: number): number => (share * 16) / 9
const FREE = pictureHeight(0.605)
const DOCKED = pictureHeight(0.455)
/** The picture never gets smaller than this while a panel is pulled up (px). */
const LEAST_PICTURE = 120

/** Safe-area inset in px as the stylesheet sees it (0 where there is no layout). */
const inset = (side: 'top' | 'bottom'): number =>
  typeof document === 'undefined'
    ? 0
    : Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(`--rf-safe-${side}`),
      ) || 0

/**
 * The heights a docked panel can take in a window `vw` × `vh`: at rest, pulled up, and (phone
 * on its side) next to the picture.
 */
export const dockRoom = (
  vw: number,
  vh: number,
  /** Other rows on screen (the tool rail, the shots). */
  rows: number,
  safe = { top: inset('top'), bottom: inset('bottom') },
): { rest: number; tall: number; beside: number } => {
  const bars = Math.max(0, safe.top - 6) + Math.max(0, safe.bottom - 10)
  const left = vh - bars - PHONE.header - PHONE.transport - PHONE.stage - rows
  return {
    rest: Math.floor(left - DOCKED * vw),
    tall: Math.floor(left - LEAST_PICTURE),
    beside: vh - bars - PHONE.header - rows,
  }
}

/**
 * CSS height of the timeline: what its rows need, less when the picture needs it more. It gives
 * way a row at a time, so the last one showing is never sliced through its label.
 */
export const timelineHeight = (need: number): string => {
  const rest = PHONE.header + PHONE.transport + PHONE.stage + PHONE.rail
  const free = `calc(var(--rf-app-h, 100dvh) - var(--rf-bar-top) - var(--rf-bar-bottom) - ${rest}px - ${(FREE * 100).toFixed(2)}vw)`
  const rows = `round(down, ${free} - ${MIN_TIMELINE}px, ${TIMELINE_ROW}px)`
  return `min(${need}px, ${MIN_TIMELINE}px + max(0px, ${rows}))`
}

/**
 * Most of the screen the conversation may take in AI mode (CSS): 'fit' leaves the picture its
 * full width share, or the docked one where the window is too short for that; 'high' (pulled
 * up) leaves a small picture.
 */
export const chatListHeight = (reach: 'fit' | 'high'): string => {
  // Header, transport, stage, shots, grabber, shortcuts and field.
  const rest = PHONE.header + PHONE.transport + PHONE.stage + 56 + 16 + 104
  const left = (vw: number) =>
    `calc(var(--rf-app-h, 100dvh) - var(--rf-bar-top) - var(--rf-bar-bottom) - ${rest}px - ${(vw * 100).toFixed(2)}vw)`
  return reach === 'fit' ? `max(112px, ${left(FREE)})` : `max(112px, ${left(pictureHeight(0.3))})`
}
/** Ruler and main track. */
const MIN_TIMELINE = 92
/** The add row and the gap above it. */
const TIMELINE_ROW = 48

/** Maximum chat column width in AI mode on desktop (px). */
export const DESKTOP_CHAT_WIDTH = 420

/** Maximum widths of the desktop side panes (px). */
export const DESKTOP_LIBRARY_WIDTH = 320
export const DESKTOP_INSPECTOR_WIDTH = 340

/** Maximum desktop timeline height (px). The preview takes the remaining height. */
export const DESKTOP_TIMELINE_HEIGHT = 260
