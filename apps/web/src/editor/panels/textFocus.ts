/**
 * One-shot hand-off from "Add text" to the text sheet: the next text field rendered for this
 * clip takes focus with its text selected, so typing replaces the placeholder.
 */
let pending: string | undefined

export const requestTextFocus = (clipId: string): void => {
  pending = clipId
}

/** True once for the clip that asked for focus. */
export const takeTextFocus = (clipId: string): boolean => {
  if (pending !== clipId) return false
  pending = undefined
  return true
}
