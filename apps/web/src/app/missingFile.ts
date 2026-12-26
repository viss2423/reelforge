/**
 * A tab that has been open for a long time can ask for a part of the app (a screen, a sheet)
 * that the host no longer has. The build it serves now has it under another name: load that.
 */
import { api } from '@/api/index.ts'
import { editorStore } from '@/state/editorStore.ts'
import { unsentWords } from '@/state/unsentWords.ts'
import { sending } from './autoUpdate.ts'
import { isNewerBuild, updateHeld } from './updates.ts'

/** What Chrome, Safari and Firefox say when an `import()` could not be loaded, and Vite for CSS. */
const FAILED =
  /dynamically imported module|importing a module script failed|valid javascript mime type|unable to preload css/i

export const couldNotLoad = (err: unknown): boolean =>
  err instanceof Error && FAILED.test(err.message)

const RELOADED = 'rf-reloaded-for'

/** Something of the user's is not on the host yet: they decide when to reload. */
const unfinished = (): boolean => {
  if (updateHeld() || sending()) return true
  const { project, sync } = editorStore.getState()
  if (project && sync.status !== 'idle' && sync.status !== 'saved') return true
  return !!unsentWords(/^\/p\/([^/]+)/.exec(location.pathname)?.[1])
}

/**
 * Reloads if that brings a build this page is not. Says whether it does; at most once for each
 * build, so a host that cannot deliver its own files ends at the error screen, not in a circle.
 */
export async function reloadForMissingFile(
  err: unknown,
  {
    served = async () => (await api.health()).web?.sha,
    mine = __APP_BUILD__,
    reload = () => location.reload(),
  }: { served?: () => Promise<string | undefined>; mine?: string; reload?: () => void } = {},
): Promise<boolean> {
  if (!couldNotLoad(err)) return false
  // No answer: the connection is what is missing, and a reload would not have it either.
  const sha = await served().catch(() => undefined)
  if (!sha || !isNewerBuild(sha, mine) || unfinished()) return false
  try {
    if (sessionStorage.getItem(RELOADED) === sha) return false
    sessionStorage.setItem(RELOADED, sha)
  } catch {
    // Without a memory of it, it could go round in circles.
    return false
  }
  reload()
  return true
}
