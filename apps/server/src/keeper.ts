/**
 * Keeps the installed server running through its updates. The launcher (a loop in a .cmd file)
 * can only start the next version after the last one ended, and starting takes seconds, minutes on
 * a busy computer: loading the program, probing FFmpeg and the graphics chip. So the server is a
 * child of this small process, and on a restart
 *
 *   1. the version `<data>/app` leads to by now is started next to the old one. It loads and
 *      probes, but leaves the library alone, and says `ready`;
 *   2. the old one is told to `leave`: it finishes, closes the library and says `left`;
 *   3. the new one is told to `go`: it opens the library, listens and says `up`.
 *
 * Nobody has to be there when that fails:
 * - A version that does not get as far as `ready` is dropped; the old one never stopped.
 * - One that does not get `up` is ended. The library is put back if it was migrated (nobody was
 *   answered since), `<data>/app` leads to the old version again and that is started.
 * - `releases/keeper.json` names the last version that was up: the way back also for a computer
 *   that was switched off in the middle.
 * - After a crash the server is started again from here: the launcher runs below normal priority,
 *   and on a computer with every core busy what it starts did not get as far as raising its own
 *   within minutes.
 *
 * What only a new start can do is left to the launcher: the keeper then ends with the exit code it
 * understands (75: start again at once, another one: after 3 s, 0: do not).
 *
 * Only Node's own modules here: the release this came from may be deleted after some updates.
 */
import { fork, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { FromKeeper, ToKeeper } from './kept.ts'
import { waitForLock } from './lock.ts'

/** Same as RESTART_EXIT_CODE (http/routes/admin.ts, not loaded here). */
const RESTART = 75
/** A new version that takes longer to load than this will not come. */
const READY_MS = Number(process.env.REELFORGE_READY_MS) || 10 * 60_000
/**
 * From `go` to `up` takes a second or two, and as long as a migration needs. Shorter than the
 * updater waits (300 s), so that only one of the two puts things back.
 */
const UP_MS = Math.min(READY_MS, 2 * 60_000)
const LEFT_MS = 15_000
/** As long as the launcher waits after a crash: the updater puts the database back meanwhile. */
const AGAIN_MS = 3_000
/** The launcher puts a log of this size aside, which it can only do between two starts. */
const LOG_BYTES = 10 * 1024 * 1024

const data = process.env.REELFORGE_DATA!
const app = path.join(data, 'app')
const library = path.join(data, 'reelforge.sqlite')
/** Made by a version that is about to migrate, there only until it is up (server.ts). */
const copy = path.join(data, 'backups', 'before-migration.sqlite')
const stateFile = path.join(data, 'releases', 'keeper.json')

const releaseNow = (): string => realpathSync.native(app)
const say = (msg: string): void =>
  console.log(JSON.stringify({ level: 30, time: Date.now(), name: 'keeper', msg }))

/** `good`: the last release that was up. `back`: it is being put back. */
interface State {
  good?: string
  back?: boolean
}
const readState = (): State => {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8')) as State
  } catch {
    return {}
  }
}
const writeState = (state: State): void => {
  mkdirSync(path.dirname(stateFile), { recursive: true })
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(state))
  renameSync(`${stateFile}.tmp`, stateFile)
}
const there = (release: string): boolean =>
  existsSync(path.join(release, 'apps', 'server', 'src', 'index.ts'))

interface Server {
  child: ChildProcess
  release: string
}
/** `stayed`: it runs because the version meant to replace it failed (for the updater). */
const start = (release: string, stayed = false): Server => {
  const server = path.join(release, 'apps', 'server')
  // So that the release this came from can be removed.
  process.chdir(release)
  const child = fork(path.join(server, 'src', 'index.ts'), [], {
    cwd: server,
    env: { ...process.env, REELFORGE_KEPT: '1', ...(stayed ? { REELFORGE_STAYED: '1' } : {}) },
    stdio: 'inherit',
  })
  return { child, release }
}
const tell = (server: Server | undefined, message: FromKeeper): void => {
  if (server?.child.connected) server.child.send(message, () => undefined)
}

const own = (release: string): string =>
  ['index.ts', 'keeper.ts', 'lock.ts']
    .map((f) => readFileSync(path.join(release, 'apps', 'server', 'src', f), 'utf8'))
    .join('\n')
const mine = own(path.join(import.meta.dirname, '..', '..', '..'))
/** Updates of the keeper itself, and of the log, need the launcher: the old, slower way. */
const needsLauncher = (release: string): boolean => {
  try {
    if (own(release) !== mine) return true
  } catch {
    // A release from before the keeper.
    return true
  }
  try {
    return statSync(path.join(data, 'logs', 'server.log')).size > LOG_BYTES
  } catch {
    return false
  }
}

let current: Server | undefined
let next: Server | undefined
/** `next` is loaded. */
let ready = false
/** The version to go back to, until the current one is `up`. */
let former: string | undefined
let late: NodeJS.Timeout | undefined
let toLauncher = false
let stopping = false

/** The library is closed: the next version may open it. */
const switchOver = (): void => {
  const taking = next!
  next = undefined
  ready = false
  run(taking, current!.release, UP_MS)
  say('the new version takes over')
}

/**
 * With no version to go back to (the first start with a keeper, or after a crash) a server that
 * hangs before it listens is still ended: the updater cannot, it finds nobody on the port. At once
 * when it has put another version in place, otherwise after READY_MS. Then `again` starts what is
 * installed. (Seconds are counted, not the clock: the computer may sleep meanwhile.)
 */
const watch = ({ child, release }: Server): NodeJS.Timeout => {
  let seconds = 0
  return setInterval(() => {
    let replaced = false
    try {
      replaced = releaseNow() !== release
    } catch {
      // The link is being changed.
    }
    if (!replaced && ++seconds * 1_000 < READY_MS) return
    say(`the server is not up (${replaced ? 'another version is installed' : 'it took too long'})`)
    child.kill()
  }, 1_000)
}

/** `from`: where to go back to when it is not up within `ms`. */
const run = (server: Server, from?: string, ms = UP_MS): void => {
  current = server
  former = from
  clearTimeout(late)
  late = from ? setTimeout(() => server.child.kill(), ms) : watch(server)
  const { child } = server
  child.on('message', (message: ToKeeper) => {
    if (server !== current) return
    if (message === 'restart') replace()
    else if (message === 'up') {
      clearTimeout(late)
      former = undefined
      writeState({ good: server.release })
    } else if (message === 'left' && next && ready) {
      switchOver()
      // It has nothing left to do but end.
      setTimeout(() => child.kill(), LEFT_MS).unref()
    }
  })
  child.once('exit', (code, signal) => {
    if (server !== current) return
    clearTimeout(late)
    // (Died while the next one was ready.)
    if (next && ready) return switchOver()
    // (While the next one was loading: that is the installed one by now, and untried.)
    const back = next && server.release
    next?.child.kill()
    next = undefined
    const ended = code ?? (signal ? 1 : 0)
    if (ended === 0 || stopping || toLauncher) process.exit(ended)
    if (former) return goBack(former)
    // It left for a version that has died since.
    if (ended === RESTART) return goBack(server.release)
    say(`the server ended with ${ended}, starting it again`)
    setTimeout(again, AGAIN_MS, ended, back)
  })
  tell(server, 'go')
}

/** After a crash, or when the updater ended a version that did not answer. */
const again = (ended: number, back?: string): void => {
  let release: string
  try {
    release = releaseNow()
  } catch {
    process.exit(ended)
  }
  if (stopping || needsLauncher(release)) process.exit(ended)
  run(start(release), back, READY_MS)
}

const pause = (ms: number): void =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Every step may be repeated: switched off in the middle, the next start begins anew. */
const goBack = (to: string): void => {
  say('the new version did not come up; going back to the one before')
  writeState({ good: to, back: true })
  for (let tries = 20; ; tries--)
    try {
      if (existsSync(copy)) {
        copyFileSync(copy, `${library}.back`)
        for (const f of ['-wal', '-shm']) rmSync(library + f, { force: true })
        renameSync(`${library}.back`, library)
        rmSync(copy)
        say('the library is as it was before the new version')
      }
      if (!existsSync(app) || releaseNow() !== to) {
        // (The link only, never the release behind it; which may be gone.)
        if (lstatSync(app, { throwIfNoEntry: false })) unlinkSync(app)
        symlinkSync(to, app, 'junction')
      }
      break
    } catch (err) {
      // A process that just ended may hold a file for a moment.
      if (tries === 0) throw err
      pause(250)
    }
  writeState({ good: to })
  run(start(to, true))
}

const replace = (): void => {
  if (next || toLauncher) return
  let release: string
  try {
    release = releaseNow()
  } catch {
    say('no version is installed; staying with this one')
    tell(current, 'stay')
    return
  }
  if (needsLauncher(release)) {
    say('restarting through the launcher')
    toLauncher = true
    tell(current, 'leave')
    return
  }
  const server = start(release)
  next = server
  const drop = (why: string): void => {
    if (next !== server) return
    next = undefined
    ready = false
    clearTimeout(timer)
    server.child.kill()
    say(`the new version did not start (${why}); staying with the old one`)
    tell(current, 'stay')
  }
  const timer = setTimeout(() => drop('it took too long'), READY_MS)
  server.child.once('error', (err) => drop(err.message))
  server.child.once('exit', (code) => drop(`exit ${code}`))
  server.child.on('message', (message: ToKeeper) => {
    if (message !== 'ready' || next !== server) return
    clearTimeout(timer)
    ready = true
    tell(current, 'leave')
  })
}

/** (Loading this file starts nothing: index.ts can do without a keeper that does not load.) */
export const keep = async (): Promise<void> => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const)
    process.on(signal, () => {
      next?.child.kill()
      next = undefined
      ready = false
      stopping = true
      if (!current?.child.connected) process.exit(0)
      tell(current, 'stop')
    })

  // Started a second time, it waits: two servers would do the same work twice. Should the first one
  // end, this one is there.
  await waitForLock(path.join(data, 'keeper.lock'), Infinity, () =>
    say('ReelForge is running already; waiting for it to end'),
  )
  const { good, back } = readState()
  if (back && good && there(good)) goBack(good)
  else {
    const release = releaseNow()
    // Not up before: switched off in the middle of an update, or one that needed the launcher.
    const untried = good !== undefined && good !== release && there(good)
    run(start(release), untried ? good : undefined, READY_MS)
  }
}
