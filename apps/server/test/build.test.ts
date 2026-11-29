import { utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectServerBuild, webBuildReader } from '../src/build.ts'
import { REPO_ROOT } from '../src/config.ts'
import { tempDir } from './helpers.ts'

describe('build identity', () => {
  it('prefers the deploy environment', () => {
    expect(
      detectServerBuild('/nowhere', {
        REELFORGE_BUILD_SHA: 'ABCDEF0123456789',
        REELFORGE_BUILD_DATE: '2026-11-28T00:00:00Z',
      }),
    ).toEqual({ sha: 'abcdef012345', date: '2026-11-28T00:00:00Z' })
  })

  it('reads build.json of a release folder, else asks git, else says dev', async () => {
    const { dir, cleanup } = await tempDir('rf-build-')
    try {
      await writeFile(
        path.join(dir, 'build.json'),
        JSON.stringify({ sha: '0123456789abcdef', date: 'd' }),
      )
      expect(detectServerBuild(dir, {})).toEqual({ sha: '0123456789ab', date: 'd' })
      await writeFile(path.join(dir, 'build.json'), '{"sha":"not a sha"}')
      // a temp dir outside any repository, with a bad build.json: dev
      const fallback = detectServerBuild(dir, {})
      expect(fallback.sha === 'dev' || /^[0-9a-f]{12}$/.test(fallback.sha)).toBe(true)
    } finally {
      await cleanup()
    }
    // this checkout is a git repository
    expect(detectServerBuild(REPO_ROOT, {}).sha).toMatch(/^[0-9a-f]{12}$/)
  })

  it('re-reads the web build when dist/build.json changes', async () => {
    const { dir, cleanup } = await tempDir('rf-webbuild-')
    try {
      const read = webBuildReader(dir)
      expect(read()).toBeUndefined()
      const file = path.join(dir, 'build.json')
      await writeFile(file, JSON.stringify({ sha: 'aaaaaaaaaaaa', date: '' }))
      expect(read()?.sha).toBe('aaaaaaaaaaaa')
      await writeFile(file, JSON.stringify({ sha: 'bbbbbbbbbbbb', date: '' }))
      const later = new Date(Date.now() + 5_000)
      await utimes(file, later, later)
      expect(read()?.sha).toBe('bbbbbbbbbbbb')
      expect(webBuildReader(undefined)()).toBeUndefined()
    } finally {
      await cleanup()
    }
  })
})
