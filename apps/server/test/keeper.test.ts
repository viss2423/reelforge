/**
 * The installed release keeps itself running through updates (src/index.ts, src/keeper.ts): the
 * real files, with a small server in place of main.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  appendFile,
  copyFile,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { tempDir } from './helpers.ts'

const SRC = path.join(import.meta.dirname, '..', 'src')
/** Answers with its name and "holds the library", which two may never do at once. */
const MAIN = `
  import { createServer } from 'node:http'
  import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
  import path from 'node:path'
  import { keptServer } from './kept.ts'
  const NAME = '%NAME%', FAIL = '%FAIL%'
  const kept = keptServer(), dir = process.env.REELFORGE_DATA
  const library = path.join(dir, 'library'), db = path.join(dir, 'reelforge.sqlite')
  const copy = path.join(dir, 'backups', 'before-migration.sqlite')
  if (FAIL === 'load') throw new Error('broken release')
  const hung = path.join(dir, 'hung')
  if (FAIL === 'hang' || (FAIL === 'hang once' && !existsSync(hung))) {
    writeFileSync(hung, '')
    await new Promise(() => setInterval(() => {}, 1000))
  }
  let stayed = process.env.REELFORGE_STAYED === '1'
  const server = createServer((req, res) => {
    if (req.url === '/restart') kept.say('restart')
    if (req.url === '/crash') process.exit(3)
    if (req.url === '/end') end(0)
    if (req.url === '/write') writeFileSync(db, 'written by ' + NAME)
    res.setHeader('connection', 'close')
    res.end(JSON.stringify({ name: NAME, pid: process.pid, stayed }))
  })
  const end = (code) => server.close(() => {
    rmSync(library)
    kept?.say('left'); kept?.release()
    process.exitCode = code
  })
  kept?.on('stay', () => (stayed = true))
  kept?.on('leave', () => end(75))
  kept?.on('stop', () => end(0))
  kept?.onAlone(() => process.exit(1))
  const go = new Promise((r) => kept?.on('go', r))
  if (kept) { kept.say('ready'); await go }
  if (existsSync(library)) {
    let there = true
    try { process.kill(Number(readFileSync(library, 'utf8')), 0) } catch { there = false }
    if (there) throw new Error('two in the library')
  }
  writeFileSync(library, String(process.pid))
  if (FAIL.startsWith('migrated')) {
    mkdirSync(path.dirname(copy), { recursive: true })
    copyFileSync(db, copy)
    writeFileSync(db, 'migrated by ' + NAME)
    if (FAIL === 'migrated, crash') process.exit(1)
    await new Promise(() => setInterval(() => {}, 1000))
  }
  if (FAIL === 'go') process.exit(1)
  server.listen(Number(0), () => {
    writeFileSync(path.join(dir, 'port'), String(server.address().port))
    kept?.say('up')
  })
`

let data: string
let clean: () => Promise<void>
let keeper: ChildProcess | undefined
let ended: Promise<number | null>
let out = ''

const release = async (name: string, fail = ''): Promise<string> => {
  const root = path.join(data, name)
  const src = path.join(root, 'apps', 'server', 'src')
  await mkdir(src, { recursive: true })
  for (const f of ['index.ts', 'keeper.ts', 'kept.ts', 'lock.ts'])
    await copyFile(path.join(SRC, f), path.join(src, f))
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}')
  await writeFile(
    path.join(src, 'main.ts'),
    MAIN.replace('%NAME%', name).replace('%FAIL%', () => fail),
  )
  return root
}
const install = async (root: string): Promise<void> => {
  await rm(path.join(data, 'app'), { force: true })
  await symlink(root, path.join(data, 'app'), 'junction')
}
const launch = (root: string): void => {
  out = ''
  keeper = run(root)
  ended = new Promise((r) => keeper!.once('exit', r))
}
const run = (root: string): ChildProcess => {
  const child = spawn(process.execPath, [path.join('src', 'index.ts')], {
    cwd: path.join(root, 'apps', 'server'),
    env: {
      ...process.env,
      REELFORGE_DATA: data,
      REELFORGE_KEPT: '',
      REELFORGE_READY_MS: '4000',
    },
  })
  for (const s of [child.stdout, child.stderr]) s!.on('data', (d) => (out += String(d)))
  return child
}
interface Said {
  name: string
  pid: number
  stayed: boolean
}
const ask = async (what = ''): Promise<Said | undefined> => {
  const port = await readFile(path.join(data, 'port'), 'utf8').catch(() => '')
  if (!port) return undefined
  return fetch(`http://localhost:${port}/${what}`)
    .then((r) => r.json() as Promise<Said>)
    .catch(() => undefined)
}
const until = async (fn: () => Promise<boolean>, ms: number): Promise<void> => {
  for (const end = Date.now() + ms; !(await fn()); await delay(20))
    if (Date.now() > end) throw new Error(`still waiting; the servers said: ${out}`)
}
const state = async (): Promise<unknown> =>
  JSON.parse(await readFile(path.join(data, 'releases', 'keeper.json'), 'utf8'))
const answered = async (name: string): Promise<Said> => {
  let said: Said | undefined
  await until(async () => (said = await ask())?.name === name, 30_000)
  return said!
}

beforeEach(async () => {
  ;({ dir: data, cleanup: clean } = await tempDir('rf-keeper-'))
  await mkdir(path.join(data, 'logs'))
})
afterEach(async () => {
  keeper?.kill('SIGKILL')
  await ended
  // Its server ends with it.
  await until(async () => (await ask()) === undefined, 10_000)
  await clean()
})

it('the next version takes over, and only then does the old one stop answering', async () => {
  const one = await release('one')
  await install(one)
  launch(one)
  await answered('one')
  await install(await release('two'))
  await ask('restart')
  const two = await answered('two')
  expect(out).not.toContain('two in the library')
  expect(keeper!.exitCode).toBeNull()

  // And again: the keeper goes on from there.
  await install(await release('three'))
  await ask('restart')
  const three = await answered('three')
  expect(three.pid).not.toBe(two.pid)
  // A copy of the library is no way back any more once a version is up: people have worked since.
  await until(async () => ((await state()) as { good: string }).good.endsWith('three'), 5_000)
}, 90_000)

it.each(['load', 'hang'])(
  'a version that fails (%s) never replaces the one running',
  async (fail) => {
    const one = await release('one')
    await install(one)
    launch(one)
    const before = await answered('one')
    await install(await release('two', fail))
    await ask('restart')
    await until(async () => (await ask())?.stayed === true, 30_000)
    expect(await ask()).toEqual({ ...before, stayed: true })

    // Nor does one that is not there at all.
    await rm(path.join(data, 'app'))
    await ask('restart')
    await until(async () => out.includes('no version is installed'), 10_000)
    expect((await ask())?.pid).toBe(before.pid)

    // The next good one still gets its turn.
    await install(await release('three'))
    await ask('restart')
    await answered('three')
  },
  90_000,
)

it.each(['go', 'migrated, crash', 'migrated, hangs'])(
  'a version that fails after the old one left (%s) is undone, with the library',
  async (fail) => {
    const one = await release('one')
    await install(one)
    launch(one)
    const before = await answered('one')
    await install(await release('two', fail))
    await ask('write')
    await ask('restart')
    await until(async () => (await ask())?.stayed === true, 30_000)
    expect(await ask()).toMatchObject({ name: 'one' })
    expect((await ask())!.pid).not.toBe(before.pid)
    expect(await readFile(path.join(data, 'reelforge.sqlite'), 'utf8')).toBe('written by one')
    expect(await realpath(path.join(data, 'app'))).toBe(await realpath(one))
    expect(await state()).toEqual({ good: await realpath(one) })
    expect(keeper!.exitCode).toBeNull()
  },
  90_000,
)

it.each([undefined, true])(
  'switched off during the switch (going back: %s), the next start still finds a version that works',
  async (back) => {
    const one = await release('one')
    const two = await release('two', 'go')
    await install(two)
    await mkdir(path.join(data, 'releases'))
    await mkdir(path.join(data, 'backups'))
    const good = await realpath(one)
    await writeFile(path.join(data, 'releases', 'keeper.json'), JSON.stringify({ good, back }))
    // Migrated already when the power went.
    await writeFile(path.join(data, 'reelforge.sqlite'), 'migrated by two')
    await writeFile(path.join(data, 'backups', 'before-migration.sqlite'), 'written by one')
    launch(two)
    await answered('one')
    expect(await readFile(path.join(data, 'reelforge.sqlite'), 'utf8')).toBe('written by one')
    expect(await realpath(path.join(data, 'app'))).toBe(good)
  },
  60_000,
)

it('started a second time it waits, and takes over when the first one ends', async () => {
  const one = await release('one')
  await install(one)
  launch(one)
  const first = await answered('one')
  const second = run(one)
  try {
    await until(async () => out.includes('running already'), 20_000)
    await delay(500)
    expect((await ask())!.pid).toBe(first.pid)
    keeper!.kill('SIGKILL')
    await until(async () => ((await ask())?.pid ?? first.pid) !== first.pid, 20_000)
    expect(out).not.toContain('two in the library')
  } finally {
    second.kill('SIGKILL')
    await new Promise((r) =>
      (second.exitCode ?? second.signalCode) ? r(0) : second.once('exit', r),
    )
  }
}, 60_000)

it('leaves to the launcher what only a new start can do', async () => {
  const one = await release('one')
  await install(one)
  launch(one)
  await answered('one')
  // Another keeper.
  const two = await release('two')
  await appendFile(path.join(two, 'apps', 'server', 'src', 'keeper.ts'), '\n// newer\n')
  await install(two)
  await ask('restart')
  expect(await ended).toBe(75)

  // The new keeper has the way back as well.
  const broken = await release('broken', 'go')
  await appendFile(path.join(broken, 'apps', 'server', 'src', 'keeper.ts'), '\n// newest\n')
  await install(broken)
  launch(broken)
  await answered('one')
  const over = ended
  keeper!.kill('SIGKILL')
  await over
  await until(async () => (await ask()) === undefined, 10_000)
  await install(two)

  // A long log, put aside between two starts.
  launch(two)
  await answered('two')
  await writeFile(path.join(data, 'logs', 'server.log'), Buffer.alloc(11 * 1024 * 1024))
  await ask('restart')
  expect(await ended).toBe(75)
}, 90_000)

it('starts the installed version again after a crash, and ends together with the server', async () => {
  const one = await release('one')
  await install(one)
  launch(one)
  const before = await answered('one')
  // (The updater goes back like this: the link first, then it ends what does not answer.)
  const two = await release('two')
  await install(two)
  await ask('crash')
  const after = await answered('two')
  expect(after.pid).not.toBe(before.pid)
  expect(keeper!.exitCode).toBeNull()

  keeper!.kill('SIGKILL')
  await until(async () => (await ask()) === undefined, 10_000)

  launch(two)
  await answered('two')
  await ask('end')
  expect(await ended).toBe(0)
}, 60_000)

it('ends a server that hangs on the very first start, when there is no version to go back to', async () => {
  await install(await release('one', 'hang once'))
  launch(path.join(data, 'one'))
  await answered('one')
  expect(out).toContain('it took too long')
  keeper!.kill('SIGKILL')
  await until(async () => (await ask()) === undefined, 10_000)
  await rm(path.join(data, 'releases'), { recursive: true })
  const hung = path.join(data, 'hung')
  await rm(hung)

  // The updater gave it up and has put the version before in place, but finds nobody to end.
  const two = await release('two', 'hang')
  await install(two)
  launch(two)
  await until(async () => existsSync(hung), 30_000)
  await install(await release('three'))
  await answered('three')
  expect(out).toContain('another version is installed')
}, 60_000)

it('a keeper that does not load is done without', async () => {
  const one = await release('one')
  const file = path.join(one, 'apps', 'server', 'src', 'keeper.ts')
  await writeFile(file, `throw new Error('broken keeper')\n${await readFile(file, 'utf8')}`)
  await install(one)
  launch(one)
  expect((await answered('one')).pid).toBe(keeper!.pid)
  expect(out).toContain('broken keeper')
}, 60_000)

it('anywhere else the server runs by itself', async () => {
  await install(await release('one'))
  const checkout = await release('checkout')
  launch(checkout)
  const { pid } = await answered('checkout')
  expect(pid).toBe(keeper!.pid)
}, 60_000)
