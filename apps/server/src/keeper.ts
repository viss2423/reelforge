/**
 * Keeps the installed server running through its updates. The launcher (a loop in a .cmd file)
 * can only start the next version after the last one ended, and starting takes seconds, minutes on
 * a busy computer: loading the program, probing FFmpeg and the graphics chip. So the server is a
 * child of this small process, and on a restart
 *
 *   1. the version `<data>/app` leads to by now is started next to the old one. It loads and
 *      probes, but leaves the library alone, and says `ready`;
 *   2. the old one is told to `leave`: it finishes, closes the library and says `left`;
 *   3. the new one is told to `go`: it opens the library and listens.
 *
 * A version that does not get as far as `ready` is dropped and the old one, still answering,
 * stays. After a crash the server is started again from here too: the launcher runs below normal
 * priority, and on a computer with every core busy what it starts did not get as far as raising
 * its own within minutes. What only a new start can do is left to it: the keeper then ends with
 * the exit code it understands (75: start again at once, another one: after 3 s, 0: do not).
 *
 * Only Node's own modules here: the release this came from may be deleted after some updates.
 */
import { fork, type ChildProcess } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { FromKeeper, ToKeeper } from './kept.ts'

/** Same as RESTART_EXIT_CODE (http/routes/admin.ts, not loaded here). */
const RESTART = 75
/** A new version that takes longer to load than this will not come. */
const READY_MS = Number(process.env.REELFORGE_READY_MS) || 10 * 60_000
const LEFT_MS = 15_000
/** As long as the launcher waits after a crash: the updater puts the database back meanwhile. */
const AGAIN_MS = 3_000
/** The launcher puts a log of this size aside, which it can only do between two starts. */
const LOG_BYTES = 10 * 1024 * 1024

const data = process.env.REELFORGE_DATA!
const releaseNow = (): string => realpathSync(path.join(data, 'app'))
const say = (msg: string): void =>
  console.log(JSON.stringify({ level: 30, time: Date.now(), name: 'keeper', msg }))

const start = (release: string): ChildProcess => {
  const server = path.join(release, 'apps', 'server')
  return fork(path.join(server, 'src', 'index.ts'), [], {
    cwd: server,
    env: { ...process.env, REELFORGE_KEPT: '1' },
    stdio: 'inherit',
  })
}
const tell = (child: ChildProcess | undefined, message: FromKeeper): void => {
  if (child?.connected) child.send(message, () => undefined)
}

const own = (release: string): string =>
  ['index.ts', 'keeper.ts']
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

let current: ChildProcess
let next: ChildProcess | undefined
let ready = false
let stopping = false

/** The library is closed: the next version may open it. */
const switchOver = (): void => {
  const taking = next!
  next = undefined
  ready = false
  keep(taking)
  tell(taking, 'go')
  say('the new version takes over')
}

const keep = (child: ChildProcess): void => {
  current = child
  child.on('message', (message: ToKeeper) => {
    if (child !== current) return
    if (message === 'restart') replace()
    else if (message === 'left' && next && ready) {
      switchOver()
      // It has nothing left to do but end.
      setTimeout(() => child.kill(), LEFT_MS).unref()
    }
  })
  child.once('exit', (code, signal) => {
    if (child !== current) return
    // (Died while the next one was ready.)
    if (next && ready) return switchOver()
    next?.kill()
    next = undefined
    const ended = code ?? (signal ? 1 : 0)
    if (ended === 0 || ended === RESTART || stopping) process.exit(ended)
    say(`the server ended with ${ended}, starting it again`)
    setTimeout(again, AGAIN_MS, ended)
  })
}

/** After a crash, or when the updater ended a version that did not answer. */
const again = (ended: number): void => {
  let release: string
  try {
    release = releaseNow()
  } catch {
    process.exit(ended)
  }
  if (stopping || needsLauncher(release)) process.exit(ended)
  const child = start(release)
  keep(child)
  tell(child, 'go')
}

const replace = (): void => {
  if (next) return
  const release = releaseNow()
  if (needsLauncher(release)) {
    say('restarting through the launcher')
    tell(current, 'leave')
    return
  }
  // So that the release this came from can be removed.
  process.chdir(release)
  const child = start(release)
  next = child
  const drop = (why: string): void => {
    if (next !== child) return
    next = undefined
    ready = false
    clearTimeout(timer)
    child.kill()
    say(`the new version did not start (${why}); staying with the old one`)
    tell(current, 'stay')
  }
  const timer = setTimeout(() => drop('it took too long'), READY_MS)
  child.once('error', (err) => drop(err.message))
  child.once('exit', (code) => drop(`exit ${code}`))
  child.on('message', (message: ToKeeper) => {
    if (message !== 'ready' || next !== child) return
    clearTimeout(timer)
    ready = true
    tell(current, 'leave')
  })
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const)
  process.on(signal, () => {
    next?.kill()
    next = undefined
    ready = false
    stopping = true
    if (!current.connected) process.exit(0)
    tell(current, 'stop')
  })

const first = start(releaseNow())
keep(first)
tell(first, 'go')
