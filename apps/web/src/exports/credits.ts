/** Historical exports without an attached credit list can't reliably use the current project. */
export function exportCredits(result: unknown): string[] {
  if (
    !result ||
    typeof result !== 'object' ||
    !('musicCredits' in result) ||
    !Array.isArray(result.musicCredits)
  )
    return []
  return [
    ...new Set(
      result.musicCredits.filter(
        (line): line is string => typeof line === 'string' && !!line.trim(),
      ),
    ),
  ]
}
export const creditsCaption = (lines: readonly string[]) =>
  lines.length ? 'Music: ' + lines.join(' | ') + ' — mixed for this reel.' : ''
