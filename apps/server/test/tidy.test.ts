/** What update.ps1 does with old releases (scripts/windows/tidy.mjs): never in the way of a new one. */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runningApp } from './updater.ts'

const TIDY = path.resolve(import.meta.dirname, '../../../scripts/windows/tidy.mjs')
let releases: string
beforeEach(async () => (releases = await mkdtemp(path.join(tmpdir(), 'rf-releases-'))))
afterEach(() => rm(releases, { recursive: true, force: true, maxRetries: 5 }))

const sha = (n: number): string => String(n).repeat(12)
const at = (name: string): string => path.join(releases, name)
const aged = async (n: number): Promise<void> => {
  const day = Date.now() / 1000 - n * 86_400
  await utimes(at(sha(n)), day, day)
}
/** Release `n`, `n` days old, with packages that are linked to each other as pnpm does. */
const release = async (n: number, files = 3): Promise<void> => {
  const packages = path.join(at(sha(n)), 'node_modules', '.pnpm')
  for (const name of ['a', 'b']) {
    await mkdir(path.join(packages, name), { recursive: true })
    await Promise.all(
      Array.from({ length: files }, (_, i) => writeFile(path.join(packages, name, `${i}.js`), 'x')),
    )
  }
  await symlink(path.join(packages, 'a'), path.join(packages, 'b', 'a'), 'junction')
  await aged(n)
}
const tidy = async (current: number, seconds = 30): Promise<Record<string, unknown>[]> => {
  const args = [TIDY, releases, at(sha(current)), '3', String(seconds)]
  const { stdout } = await promisify(execFile)(process.execPath, args)
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}
const there = async (): Promise<string[]> =>
  (await readdir(releases)).filter((name) => name !== 'tidy.json').toSorted()

it('keeps the three newest and the one in use, and what others link to', async () => {
  await Promise.all([1, 2, 3, 4, 5, 6].map((n) => release(n)))
  const kept = path.join(releases, 'packages')
  await mkdir(kept)
  await writeFile(path.join(kept, 'shared.js'), 'x')
  await symlink(kept, path.join(at(sha(6)), 'shared'), 'junction')
  await aged(6)

  const said = await tidy(5)
  expect(await there()).toEqual([...[1, 2, 3, 5].map(sha), 'packages'])
  expect(await readdir(kept)).toEqual(['shared.js'])
  expect(said.filter((s) => s.step === 'pruned').map((s) => s.dir)).toEqual([sha(4), sha(6)])
})

it('shared packages go when no release on the disk needs them', async () => {
  const packages = ['packages-aa', 'packages-bb', 'packages-cc']
  await Promise.all([1, 2, 3, 4].map((n) => release(n)))
  await Promise.all(packages.map((name) => mkdir(path.join(at(name), '@'), { recursive: true })))
  // One is needed by a release that is only kept for going back, one by a release that goes now.
  await writeFile(path.join(at(sha(3)), '.packages'), 'packages-aa\r\n')
  await writeFile(path.join(at(sha(4)), '.packages'), 'packages-bb\r\n')
  await symlink(path.join(at('packages-bb'), '@'), path.join(at(sha(4)), 'linked'), 'junction')
  await Promise.all([3, 4].map(aged))
  // Put aside by an install that was cut off.
  await mkdir(at('old-packages-aa-20260101000000'))

  await tidy(1)
  expect(await there()).toEqual([...[1, 2, 3].map(sha), 'packages-aa'])
})

it('stops when its time is up, and goes on at the next run', async () => {
  await Promise.all([1, 2, 3].map((n) => release(n)))
  await release(4, 1500)
  // The time is over as soon as it has begun.
  await tidy(1, 0.02)
  const left = (await there()).filter((name) => ![1, 2, 3].map(sha).includes(name))
  expect(left).toHaveLength(1)
  // Begun or not: half of it never looks like a release to go back to.
  const whole = async () =>
    (await readdir(path.join(at(left[0]!), 'node_modules', '.pnpm', 'a'))).length === 1500
  expect(left[0] === `old-${sha(4)}` || (await whole())).toBe(true)
  await tidy(1)
  expect(await there()).toEqual([1, 2, 3].map(sha))
})

// Elsewhere a folder goes although a program works in it.
it.runIf(process.platform === 'win32')(
  'tries one that is held once a day, and takes the others',
  async () => {
    await Promise.all([1, 2, 3, 4, 5].map((n) => release(n)))
    const cwd = path.join(at(sha(4)), 'node_modules')
    const program = spawn(process.execPath, ['-e', 'console.log(1);setInterval(()=>{},1e3)'], {
      cwd,
    })
    try {
      await new Promise((r) => program.stdout.once('data', r))
      const said = await tidy(1)
      expect(said).toContainEqual(expect.objectContaining({ step: 'prune-stuck', dir: sha(4) }))
      expect(existsSync(at(sha(5)))).toBe(false)
      expect(await tidy(1)).toEqual([])
    } finally {
      program.kill()
      await new Promise((r) => program.once('exit', r))
    }
    expect(await tidy(1)).toEqual([])
    // A day later.
    const notes = JSON.parse(await readFile(at('tidy.json'), 'utf8')) as Record<string, number>
    await writeFile(at('tidy.json'), JSON.stringify({ [sha(4)]: notes[sha(4)]! - 86_400_000 }))
    await tidy(1)
    expect(await there()).toEqual([1, 2, 3].map(sha))
  },
  30_000,
)

// The updater itself, at a server that is up to date.
it.runIf(process.platform === 'win32')(
  'the updater tidies with its lock free, and only while nobody uses the app',
  async () => {
    const data = releases
    releases = path.join(data, 'releases')
    await mkdir(releases)
    await Promise.all([1, 2, 3].map((n) => release(n)))
    await release(4, 4000)
    const app = await runningApp(data, sha(1))
    const update = () => app.update('-Sha', sha(1))
    app.says.seen = 5
    try {
      await update()
      expect(await there()).toContain(sha(4))
      app.says.seen = 3600
      let over = false
      const run = update().finally(() => (over = true))
      while (!over && !existsSync(at(`old-${sha(4)}`))) await new Promise((r) => setTimeout(r, 5))
      // Another run could begin now.
      const lock = await open(at('update.lock'), 'r+')
      const busy = existsSync(at(`old-${sha(4)}`))
      await lock.close()
      const log = async () =>
        readFile(path.join(data, 'logs', 'update.log'), 'utf8').catch(() => '')
      expect([busy, (await run).stderr, await log()]).toEqual([
        true,
        '',
        expect.stringMatching(/pruned/),
      ])
      expect(await there()).not.toContain(`old-${sha(4)}`)
    } finally {
      app.close()
      releases = data
    }
  },
  120_000,
)
