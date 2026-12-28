/** Which commit update.ps1 takes: the newest that passed, and never one from before. */
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { runningApp, type Running } from './updater.ts'

type Checks = 'success' | 'failure' | 'running'

describe.runIf(process.platform === 'win32')('the commit an update takes', () => {
  let data: string
  let app: Running
  let github: Server
  /** Commits of main, oldest first, and one that is on no branch. */
  const c = { old: '', mid: '', new: '', head: '', stray: '' }
  let checks: Checks = 'running'
  let green: string | undefined
  let asked: string[] = []
  const releases = (): string => path.join(data, 'releases')

  beforeAll(async () => {
    data = await mkdtemp(path.join(tmpdir(), 'rf-green-'))
    const main = path.join(data, 'main')
    await mkdir(main)
    await mkdir(releases())
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], {
        cwd: main,
        encoding: 'utf8',
      }).trim()
    git('init', '-q', '-b', 'main')
    const commit = (name: string): string => {
      git('commit', '-q', '--allow-empty', '-m', name)
      return git('rev-parse', 'HEAD')
    }
    c.old = commit('old')
    c.mid = commit('mid')
    git('switch', '-q', '-c', 'other')
    c.stray = commit('stray')
    git('switch', '-q', 'main')
    c.new = commit('new')
    git('clone', '-q', '--bare', main, path.join(releases(), 'repo.git'))
    // The updater has to fetch this one.
    c.head = commit('head')
    app = await runningApp(data, c.mid.slice(0, 12))
    github = createServer((req, res) => {
      asked.push(req.url!)
      const say = (o: object): void => void res.end(JSON.stringify(o))
      res.setHeader('content-type', 'application/json')
      if (req.url!.endsWith('/commits/main')) return say({ sha: c.head })
      if (req.url!.includes('/check-runs'))
        return say({
          check_runs: [
            { status: 'completed', conclusion: 'success' },
            checks === 'running'
              ? { status: 'in_progress', conclusion: null }
              : { status: 'completed', conclusion: checks },
          ],
        })
      if (green === undefined) return void res.writeHead(500).end()
      say({ workflow_runs: green ? [{ head_sha: green }] : [] })
    })
    await new Promise<void>((r) => github.listen(0, '127.0.0.1', r))
  })
  afterEach(async () => {
    asked = []
    await rm(path.join(releases(), 'bad.txt'), { force: true })
    await rm(path.join(data, 'logs'), { recursive: true, force: true })
  })
  afterAll(async () => {
    app.close()
    github.close()
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
  })

  /** What it set out to install (these commits hold no app: it does not get further). */
  const took = async (api?: string): Promise<string | undefined> => {
    const { port } = github.address() as AddressInfo
    await app.update('-GitHubApi', api ?? `http://127.0.0.1:${port}`)
    const log = await readFile(path.join(data, 'logs', 'update.log'), 'utf8').catch(() => '')
    const line = log.split('\n').find((l) => l.includes('"deploy-start"'))
    return line && (JSON.parse(line.replace(/^\uFEFF/, '')) as { sha: string }).sha
  }
  const state = async (): Promise<{ result: string; message: string }> =>
    JSON.parse(
      (await readFile(path.join(releases(), 'state.json'), 'utf8')).replace(/^\uFEFF/, ''),
    ) as { result: string; message: string }

  it.each([
    ['the head, when it passed', 'success', 'new', 'head'],
    ['the last that passed, while the head is checked', 'running', 'new', 'new'],
    ['the last that passed, when the head failed', 'failure', 'new', 'new'],
    ['nothing, when that is the one in use', 'running', 'mid', undefined],
    ['nothing, when that is from before the one in use', 'running', 'old', undefined],
    ['nothing, when that is on another branch', 'running', 'stray', undefined],
  ] as const)(
    'is %s',
    async (_, is, passed, want) => {
      checks = is
      green = c[passed]
      expect(await took()).toBe(want && c[want].slice(0, 12))
      // Sixty requests an hour are free, and it looks every five minutes.
      expect(asked).toHaveLength(is === 'success' ? 2 : 3)
    },
    120_000,
  )

  it('is not one that was rolled back', async () => {
    checks = 'running'
    green = c.new
    await appendFile(path.join(releases(), 'bad.txt'), `${c.new.slice(0, 12)}\r\n`)
    expect(await took()).toBeUndefined()
    expect((await state()).result).toBe('waiting-ci')
  }, 120_000)

  it('is none while GitHub does not answer, for one question or for all', async () => {
    checks = 'running'
    green = undefined
    expect(await took()).toBeUndefined()
    expect((await state()).result).toBe('waiting-ci')
    expect(await took('http://127.0.0.1:9')).toBeUndefined()
    expect((await state()).result).toBe('failed')
  }, 120_000)
})
