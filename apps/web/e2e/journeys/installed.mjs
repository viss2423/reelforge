/** Runs this checkout as the installed app is run: from `<data>/app`, with the keeper. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import path from 'node:path'

const data = process.env.REELFORGE_DATA
const app = path.join(data, 'app')
mkdirSync(data, { recursive: true })
if (!existsSync(app))
  symlinkSync(path.resolve(import.meta.dirname, '../../../..'), app, 'junction')
const cwd = path.join(app, 'apps', 'server')
const run = () => {
  const c = spawn(process.execPath, [path.join(cwd, 'src', 'index.ts')], { cwd, stdio: 'inherit' })
  c.on('exit', (code) => {
    if (code) setTimeout(run, code === 75 ? 0 : 3000)
    else process.exit(0)
  })
  process.once('SIGTERM', () => c.kill())
}
run()
