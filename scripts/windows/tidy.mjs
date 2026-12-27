/**
 * Takes away releases that are no longer needed. Run by update.ps1 after its lock is free, and for
 * a limited time: what is left goes on at the next run, so that a new version never waits for it.
 *
 *   node tidy.mjs <releases folder> <release in use, or none> <how many to keep> <seconds>
 *
 * A release is renamed first (`old-<sha>`): half a release must never be taken for one to go back
 * to. One that will not go, because some program works in its folder, is tried once a day.
 * Prints what happened, one JSON object a line.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { readdir, rename, rm, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'

const DAY = 24 * 3_600_000
const AT_ONCE = 16
const [, , releases, current, keep, seconds] = process.argv
const end = Date.now() + Number(seconds) * 1000
const late = () => Date.now() >= end
const say = (step, data) => console.log(JSON.stringify({ step, ...data }))

const notes = path.join(releases, 'tidy.json')
const failed = (() => {
  try {
    return JSON.parse(readFileSync(notes, 'utf8'))
  } catch {
    return {}
  }
})()
const mayTry = (sha) => !(Date.now() - failed[sha] < DAY)

/** Deletes a folder, many files at once, until the time is up. True when it is gone. */
async function clear(dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return true
    throw err
  }
  let whole = true
  let next = 0
  const work = async () => {
    while (next < entries.length) {
      if (late()) {
        whole = false
        return
      }
      const entry = entries[next++]
      const at = path.join(dir, entry.name)
      // (A link goes, never what it leads to: every package is linked to others.)
      if (entry.isSymbolicLink()) await unlink(at).catch(() => rmdir(at))
      else if (entry.isDirectory()) {
        if (!(await clear(at))) whole = false
      } else await rm(at, { force: true, maxRetries: 2 })
    }
  }
  // Folders within folders share the number, or there would be thousands at once.
  const results = await Promise.allSettled(
    Array.from({ length: entries.some((e) => e.isDirectory()) ? 4 : AT_ONCE }, work),
  )
  const wrong = results.find((r) => r.status === 'rejected')
  if (wrong) throw wrong.reason
  if (whole) await rmdir(dir)
  return whole
}

const inUse = path.resolve(current).toLowerCase()
const found = readdirSync(releases, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^(old-)?[0-9a-f]{12}$/.test(d.name))
  .map((d) => ({ name: d.name, sha: d.name.slice(-12), at: path.join(releases, d.name) }))
const unused = found
  .filter((d) => d.name === d.sha)
  .map((d) => ({ ...d, time: statSync(d.at).mtimeMs }))
  .toSorted((a, b) => b.time - a.time)
  .slice(Number(keep))
  .filter((d) => path.resolve(d.at).toLowerCase() !== inUse)

for (const d of [...found.filter((x) => x.name !== x.sha), ...unused]) {
  if (late()) break
  if (!mayTry(d.sha)) continue
  const from = Date.now()
  const at = path.join(releases, `old-${d.sha}`)
  try {
    if (d.at !== at) {
      await rename(d.at, at)
      say('prune-release', { dir: d.sha })
    }
    if (await clear(at)) {
      delete failed[d.sha]
      say('pruned', { dir: d.sha, seconds: Math.round((Date.now() - from) / 100) / 10 })
    }
  } catch (err) {
    failed[d.sha] = Date.now()
    say('prune-stuck', { dir: d.sha, error: String(err.code ?? err) })
  }
}

// Notes on releases that have gone some other way are not kept.
const left = Object.entries(failed).filter(([sha]) =>
  [sha, `old-${sha}`].some((name) => existsSync(path.join(releases, name))),
)
if (left.length || existsSync(notes)) writeFileSync(notes, JSON.stringify(Object.fromEntries(left)))
const bare = path.join(releases, 'repo.git')
if (existsSync(bare))
  try {
    execFileSync('git', ['worktree', 'prune'], { cwd: bare, stdio: 'ignore', windowsHide: true })
  } catch {
    // The next installation does it as well.
  }
