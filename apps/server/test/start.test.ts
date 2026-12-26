/** The program the launcher starts (src/index.ts). */
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const { PRIORITY_ABOVE_NORMAL, PRIORITY_BELOW_NORMAL } = os.constants.priority
const INDEX = path.join(import.meta.dirname, '..', 'src', 'index.ts')

// Elsewhere only an administrator may go above normal.
it.runIf(process.platform === 'win32')(
  'goes first before the server is loaded, however low the launcher runs',
  async () => {
    // Says the priority at which each of the server's own files is loaded, and stops at the config.
    const watch = `
      import os from 'node:os'
      import { registerHooks } from 'node:module'
      os.setPriority(${PRIORITY_BELOW_NORMAL})
      registerHooks({
        load(url, context, next) {
          const file = url.split('/src/')[1]
          if (file) console.log(file, os.getPriority())
          if (file === 'config.ts') process.exit(0)
          return next(url, context)
        },
      })`
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(watch)}`, INDEX],
      { env: { ...process.env, NODE_OPTIONS: '' } },
    )
    const loaded = stdout.trim().split(/\r?\n/)
    expect(loaded[0]).toBe(`index.ts ${PRIORITY_BELOW_NORMAL}`)
    expect(loaded.slice(1)).not.toEqual([])
    const late = loaded.slice(1).filter((line) => !line.endsWith(` ${PRIORITY_ABOVE_NORMAL}`))
    expect(late).toEqual([])
  },
  60_000,
)
