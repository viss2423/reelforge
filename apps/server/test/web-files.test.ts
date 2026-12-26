/** Which old web files an update keeps for tabs that have not reloaded (scripts/windows). */
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { tempDir } from './helpers.ts'

type Keep = (
  release: string,
  before: string | undefined,
  sha: string,
  now?: number,
) => { own: number; linked: number; builds: number }
const { keepWebFiles } = (await import(
  new URL('../../../scripts/windows/web-files.mjs', import.meta.url).href
)) as { keepWebFiles: Keep }

const DAY = 24 * 3600_000
let dir: string
let cleanup: () => Promise<void>
beforeEach(async () => ({ dir, cleanup } = await tempDir()))
afterEach(() => cleanup())

const assets = (sha: string) => path.join(dir, sha, 'apps', 'web', 'dist', 'assets')
const build = async (sha: string, files = [`${sha}.js`]) => {
  await mkdir(assets(sha), { recursive: true })
  for (const f of files) await writeFile(path.join(assets(sha), f), f)
}
const update = async (sha: string, before: string | undefined, now: number, files?: string[]) => {
  await build(sha, files)
  return keepWebFiles(path.join(dir, sha), before && path.join(dir, before), sha, now)
}

it('keeps the files of the five newest builds, and of all from the last seven days', async () => {
  await update('b0', undefined, 0)
  for (let n = 1; n <= 8; n++) await update(`b${n}`, `b${n - 1}`, n * 3 * DAY)
  // Day 24: b4 to b8 are the newest five, days 12 to 24; nothing older is within seven days.
  expect(await readdir(assets('b8'))).toEqual(['b4.js', 'b5.js', 'b6.js', 'b7.js', 'b8.js'])
  // Many builds on one day: all of them stay, with those of days 21 and 24.
  for (let n = 9; n <= 20; n++) await update(`b${n}`, `b${n - 1}`, 25 * DAY + n)
  expect(await readdir(assets('b20'))).toHaveLength(12 + 2)
})

it('links them: no second copy, and they outlive the release they came from', async () => {
  await update('old', undefined, 0)
  await update('new', 'old', DAY)
  const file = path.join(assets('new'), 'old.js')
  expect((await stat(file)).nlink).toBe(2)
  await rm(path.join(dir, 'old'), { recursive: true })
  expect(await readFile(file, 'utf8')).toBe('old.js')
})

it('takes a release from before the list as one build, with all its files', async () => {
  await build('old', ['a.js', 'a.js.br', 'same.js'])
  expect(await update('new', 'old', DAY, ['b.js', 'same.js'])).toEqual({
    own: 2,
    linked: 2,
    builds: 2,
  })
  expect(await readdir(assets('new'))).toEqual(['a.js', 'a.js.br', 'b.js', 'same.js'])
})

it('counts what it linked as somebody else’s when the update comes back', async () => {
  await update('old', undefined, 0)
  await update('new', 'old', DAY)
  expect(keepWebFiles(path.join(dir, 'new'), path.join(dir, 'old'), 'new', 2 * DAY)).toEqual({
    own: 1,
    linked: 0,
    builds: 2,
  })
})
