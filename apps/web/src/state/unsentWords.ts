/**
 * What is typed in a reel's chat and not sent yet. Kept for this tab, so that a reload or the
 * error screen, which both take the text field away, give it back.
 */
const key = (projectId: string) => `rf.unsent.${projectId}`

export const unsentWords = (projectId: string | undefined): string => {
  if (!projectId) return ''
  try {
    return sessionStorage.getItem(key(projectId)) ?? ''
  } catch {
    return ''
  }
}

export const keepUnsentWords = (projectId: string | undefined, text: string): void => {
  if (!projectId) return
  try {
    if (text.trim()) sessionStorage.setItem(key(projectId), text)
    else sessionStorage.removeItem(key(projectId))
  } catch {
    // No storage: the words live as long as the field, as before.
  }
}
