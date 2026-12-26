/**
 * web-files.mjs <release> <release before> <commit>
 *
 * A tab that has not reloaded since an update still asks for the hashed files of its own build.
 * They are linked into the new release (no second copy, a moment even for thousands): those of
 * the newest builds, and of every build younger than a week. `web-files.json` in the release says
 * which build brought which file. A tab older than that reloads (apps/web/src/app/missingFile.ts).
 */
import {
  copyFileSync,
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const NEWEST = 5
const YOUNG_MS = 7 * 24 * 3600_000

const assets = (release) => path.join(release, 'apps', 'web', 'dist', 'assets')
const list = (dir) => (existsSync(dir) ? readdirSync(dir) : [])
const known = (release) => {
  try {
    return JSON.parse(readFileSync(path.join(release, 'web-files.json'), 'utf8')).builds
  } catch {
    return undefined
  }
}

export const keepWebFiles = (release, before, sha, now = Date.now()) => {
  const to = assets(release)
  // Asked again for the same build (an update that had to wait): what it linked is not its own.
  const own = known(release)?.find((b) => b.sha === sha) ?? { sha, at: now, files: list(to) }
  const from = before ? assets(before) : ''
  // A release from before this list: all it has counts as one build.
  const earlier = before ? (known(before) ?? [{ sha: 'earlier', at: now, files: list(from) }]) : []
  const builds = [own, ...earlier.filter((b) => b.sha !== sha)].filter(
    (b, i) => i < NEWEST || now - b.at < YOUNG_MS,
  )
  const there = new Set(list(to))
  let linked = 0
  for (const file of new Set(builds.slice(1).flatMap((b) => b.files))) {
    if (there.has(file) || !existsSync(path.join(from, file))) continue
    try {
      linkSync(path.join(from, file), path.join(to, file))
    } catch {
      // Another drive, or a file system without links.
      copyFileSync(path.join(from, file), path.join(to, file))
    }
    linked++
  }
  writeFileSync(path.join(release, 'web-files.json'), JSON.stringify({ builds }))
  return { own: own.files.length, linked, builds: builds.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , release, before, sha] = process.argv
  console.log(JSON.stringify(keepWebFiles(release, before, sha)))
}
