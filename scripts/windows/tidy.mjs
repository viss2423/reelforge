/**
 * Takes away releases that are no longer needed. Run by update.ps1 after its lock is free, and for
 * a limited time: what is left goes on at the next run, so that a new version never waits for it.
 *
 *   node tidy.mjs <releases folder> <release in use, or none> <how many to keep> <seconds>
 *
 * A release is renamed first (`old-<sha>`): half a release must never be taken for one to go back
 * to. One that will not go, because some program works in its folder, is tried once a day.
 * The packages that releases share (`packages-<lockfile>`) go when no release on the disk needs them.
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
const mayTry = (name) => !(Date.now() - failed[name] < DAY)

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
const folders = () =>
  readdirSync(releases, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
const isRelease = (name) => /^[0-9a-f]{12}$/.test(name)
const isPackages = (name) => /^packages-[0-9a-f]+$/.test(name)

/** Whether a release on the disk says it needs these packages, the ones kept for going back too. */
const needed = (name) =>
  folders()
    .filter(isRelease)
    .some((dir) => {
      try {
        return readFileSync(path.join(releases, dir, '.packages'), 'utf8').trim() === name
      } catch {
        return false
      }
    })

/** Renames it and deletes what the time allows. */
async function remove(name) {
  if (late() || !mayTry(name)) return
  const from = Date.now()
  const aside = name.startsWith('old-') ? name : `old-${name}`
  const at = path.join(releases, aside)
  const dir = name.replace(/^old-/, '')
  try {
    if (aside !== name) {
      await rename(path.join(releases, name), at)
      if (isPackages(name) && needed(name)) {
        // An update that began just now needs them.
        await rename(at, path.join(releases, name))
        return
      }
      say('prune-release', { dir })
    }
    if (await clear(at)) {
      delete failed[name]
      say('pruned', { dir, seconds: Math.round((Date.now() - from) / 100) / 10 })
    }
  } catch (err) {
    failed[existsSync(at) ? aside : name] = Date.now()
    say('prune-stuck', { dir, error: String(err.code ?? err) })
  }
}

for (const name of folders().filter((n) => n.startsWith('old-'))) await remove(name)
const unused = folders()
  .filter(isRelease)
  .map((name) => ({ name, time: statSync(path.join(releases, name)).mtimeMs }))
  .toSorted((a, b) => b.time - a.time)
  .slice(Number(keep))
  .filter(({ name }) => path.resolve(releases, name).toLowerCase() !== inUse)
for (const { name } of unused) await remove(name)
for (const name of folders().filter((n) => isPackages(n) && !needed(n))) await remove(name)

// Notes on what has gone some other way are not kept.
const left = Object.entries(failed).filter(([name]) => existsSync(path.join(releases, name)))
if (left.length || existsSync(notes)) writeFileSync(notes, JSON.stringify(Object.fromEntries(left)))
const bare = path.join(releases, 'repo.git')
if (existsSync(bare))
  try {
    execFileSync('git', ['worktree', 'prune'], { cwd: bare, stdio: 'ignore', windowsHide: true })
  } catch {
    // The next installation does it as well.
  }
