/**
 * Build identity: which commit the running server and the served web app were built from.
 * Lets devices tell two deploys of the same package version apart (the PWA compares the
 * served web build with its own on every WebSocket hello and offers "Update available").
 *
 * Server build, first found:
 *   1. `REELFORGE_BUILD_SHA` / `REELFORGE_BUILD_DATE` (set by the deploy script),
 *   2. `build.json` at the repository / release root (written by scripts/windows/update.ps1),
 *   3. `git rev-parse` of the checkout (development),
 *   4. `dev`.
 * Web build: `build.json` that the Vite build writes into `apps/web/dist`, re-read when it
 * changes (a rebuilt dist is picked up without a restart).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export interface BuildInfo {
  /** Commit (12 hex chars) or 'dev'. */
  sha: string
  /** ISO commit date, '' when unknown. */
  date: string
}

const SHA = /^[0-9a-f]{7,40}$/i

const parseBuild = (text: string): BuildInfo | undefined => {
  try {
    const j = JSON.parse(text) as { sha?: unknown; date?: unknown }
    if (typeof j.sha !== 'string' || !SHA.test(j.sha)) return undefined
    return { sha: j.sha.slice(0, 12).toLowerCase(), date: typeof j.date === 'string' ? j.date : '' }
  } catch {
    return undefined
  }
}

const git = (root: string, args: string[]): string =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 3_000,
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  }).trim()

/** Server build info (see module docs). Pure apart from the file/git lookups. */
export const detectServerBuild = (
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): BuildInfo => {
  const envSha = env.REELFORGE_BUILD_SHA
  if (envSha && SHA.test(envSha))
    return { sha: envSha.slice(0, 12).toLowerCase(), date: env.REELFORGE_BUILD_DATE ?? '' }
  try {
    const fromFile = parseBuild(readFileSync(path.join(root, 'build.json'), 'utf8'))
    if (fromFile) return fromFile
  } catch {
    // no build.json: a development checkout
  }
  try {
    const sha = git(root, ['rev-parse', 'HEAD'])
    if (SHA.test(sha)) {
      let date = ''
      try {
        date = git(root, ['log', '-1', '--format=%cI'])
      } catch {
        // leave the date empty
      }
      return { sha: sha.slice(0, 12).toLowerCase(), date }
    }
  } catch {
    // no git
  }
  return { sha: 'dev', date: '' }
}

/** Reads `<dist>/build.json`, cached until the file changes. */
export const webBuildReader = (dist: string | undefined): (() => BuildInfo | undefined) => {
  let cached: { mtime: number; value: BuildInfo | undefined } | undefined
  return () => {
    if (!dist) return undefined
    const file = path.join(dist, 'build.json')
    try {
      const mtime = statSync(file).mtimeMs
      if (cached?.mtime !== mtime) cached = { mtime, value: parseBuild(readFileSync(file, 'utf8')) }
      return cached.value
    } catch {
      cached = undefined
      return undefined
    }
  }
}
