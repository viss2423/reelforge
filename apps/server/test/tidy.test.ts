/** What update.ps1 does with old releases (scripts/windows/tidy.mjs): never in the way of a new one. */
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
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
import { createCa, issueLeaf } from '../src/net/certs.ts'

const TIDY = path.resolve(import.meta.dirname, '../../../scripts/windows/tidy.mjs')
const UPDATE = path.join(path.dirname(TIDY), 'update.ps1')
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
    const ca = await createCa('test')
    const tls = await issueLeaf(ca, { dns: ['localhost'], ips: ['127.0.0.1'] })
    let seen = 5
    const app = createServer(tls, (_, res) => {
      res.setHeader('content-type', 'application/json')
      const updates = { enabled: true }
      res.end(JSON.stringify({ ok: true, idle: true, seen, updates, build: { sha: sha(1) } }))
    })
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r))
    const { port } = app.address() as AddressInfo
    const data = releases
    releases = path.join(data, 'releases')
    await mkdir(releases)
    await Promise.all([1, 2, 3].map((n) => release(n)))
    await release(4, 4000)
    const update = () =>
      promisify(execFile)(
        'powershell',
        `-NoProfile|-ExecutionPolicy|Bypass|-File|${UPDATE}|-DataDir|${data}|-HttpsPort|${port}|-Sha|${sha(1)}|-NodePath|${process.execPath}`.split(
          '|',
        ),
      )
    try {
      await update()
      expect(await there()).toContain(sha(4))
      seen = 3600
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
      app.closeAllConnections()
      releases = data
    }
  },
  120_000,
)
