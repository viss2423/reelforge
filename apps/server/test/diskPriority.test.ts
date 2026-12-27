/** Whatever the launcher's priority: the server and the programs it starts reach the disk like any other. */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { diskPriority, lowDisk } from '../src/diskPriority.ts'
import { run } from '../src/media/ffmpeg.ts'

const SRC = path.join(import.meta.dirname, '..', 'src')
const MODULE = pathToFileURL(path.join(SRC, 'diskPriority.ts')).href
const own = `import { diskPriority } from '${MODULE}'; console.log(diskPriority().disk)`

/** Starts src/index.ts after `first`; `then` runs as soon as the server itself would load. */
const start = (first: string, then: string) => {
  const watch = `
    import { registerHooks } from 'node:module'
    ${first}
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith('/src/config.ts')) return next(url, context)
        ${then}
        process.exit(0)
      },
    })`
  return promisify(execFile)(
    process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(watch)}`, path.join(SRC, 'index.ts')],
    { env: { ...process.env, NODE_OPTIONS: '' } },
  )
}

it.runIf(process.platform === 'win32')(
  'starts with low disk priority, takes the normal one and hands it on',
  async () => {
    const { stdout } = await start(
      `import { execFileSync } from 'node:child_process'
       import { diskPriority, lowDisk } from '${MODULE}'
       lowDisk(process.pid)
       const child = () => execFileSync(process.execPath,
         ['--input-type=module', '-e', ${JSON.stringify(own)}], { stdio: 'pipe' }).toString().trim()
       console.log('before', diskPriority().disk, child())`,
      `console.log('after', diskPriority().disk, child())`,
    )
    expect(stdout.trim().split(/\r?\n/)).toEqual(['before 1 1', 'after 2 2'])
  },
  60_000,
)

it.runIf(process.platform === 'win32')(
  'starts all the same where it cannot be set, and says so once',
  async () => {
    const { stdout, stderr } = await start(
      'process.getBuiltinModule = () => undefined',
      `console.log('goes on')`,
    )
    expect(stdout.trim()).toBe('goes on')
    expect(stderr.match(/disk priority stays as the launcher set it/g)).toHaveLength(1)
  },
  60_000,
)

it.runIf(process.platform === 'win32')(
  'lets a program nobody waits for go last',
  async () => {
    const priorityOf = async (lowPriority: boolean): Promise<string> => {
      // (A moment first: its priority is set once it runs.)
      const late = [
        '--input-type=module',
        '-e',
        `await new Promise((r) => setTimeout(r, 300));${own}`,
      ]
      const { stdout } = await run(process.execPath, late, { captureStdout: true, lowPriority })
      return stdout.toString().trim()
    }
    expect(await priorityOf(true)).toBe('1')
    expect(await priorityOf(false)).toBe(String(diskPriority().disk))
    // One that has ended already is no error.
    lowDisk(4_000_000)
  },
  60_000,
)
