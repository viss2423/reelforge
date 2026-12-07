/**
 * Learning log: the store (append, cap + rotation, torn lines, concurrent writers) and the
 * authenticated `/api/assist/log` routes.
 */
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssistLog, assistLogFile, type AssistLogInput } from '../../src/ai/assist/log.ts'
import { tempDir } from '../helpers.ts'
import { makeApp, REMOTE, type Harness } from './harness.ts'

const entry = (request: string, over: Partial<AssistLogInput> = {}): AssistLogInput => ({
  surface: 'chat',
  request,
  intents: [],
  outcome: 'not_understood',
  ranker: 'llm',
  ...over,
})

let cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const c of cleanups) await c()
  cleanups = []
})
const tmp = async () => {
  const t = await tempDir('rf-assistlog-')
  cleanups.push(t.cleanup)
  return t.dir
}

describe('AssistLog', () => {
  it('appends JSON lines and lists newest first', async () => {
    const dir = await tmp()
    const log = new AssistLog(assistLogFile(dir))
    expect(await log.list()).toEqual([])
    await log.append(entry('make it pop'), new Date('2026-12-01T10:00:00Z'))
    await log.append(
      entry('brighter', { outcome: 'undone', intents: ['brighter'], ranker: 'keywords' }),
    )
    const list = await log.list()
    expect(list.map((e) => e.request)).toEqual(['brighter', 'make it pop'])
    expect(list[1]).toMatchObject({ at: '2026-12-01T10:00:00.000Z', surface: 'chat' })
    expect(list[0]).toMatchObject({ outcome: 'undone', intents: ['brighter'] })
    const text = await readFile(path.join(dir, 'assist', 'requests.jsonl'), 'utf8')
    expect(text.trim().split('\n')).toHaveLength(2)
  })

  it('keeps only the newest entries (rotates past the cap)', async () => {
    const dir = await tmp()
    const log = new AssistLog(assistLogFile(dir), 10)
    for (let i = 0; i < 30; i++) await log.append(entry(`req ${i}`))
    const list = await log.list()
    expect(list).toHaveLength(10)
    expect(list[0]!.request).toBe('req 29')
    expect(list.at(-1)!.request).toBe('req 20')
    // Never more than the cap + slack on disk, and no temp files left behind.
    const lines = (await readFile(log.file, 'utf8')).trim().split('\n')
    expect(lines.length).toBeLessThanOrEqual(12)
    expect((await readdir(path.dirname(log.file))).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('survives concurrent writers and stores every entry once', async () => {
    const dir = await tmp()
    const file = assistLogFile(dir)
    const a = new AssistLog(file, 5)
    await Promise.all(Array.from({ length: 40 }, (_, i) => a.append(entry(`r${i}`))))
    const list = await a.list()
    expect(list.map((e) => e.request)).toEqual(['r39', 'r38', 'r37', 'r36', 'r35'])
  })

  it('a line torn by a crash (no newline at the end) does not swallow the next entry', async () => {
    const dir = await tmp()
    const file = assistLogFile(dir)
    await mkdir(path.dirname(file), { recursive: true })
    const ok = JSON.stringify({ ...entry('ok'), at: '2026-12-01T00:00:00Z' })
    await writeFile(file, `${ok}\n${ok.slice(0, 25)}`)
    const log = new AssistLog(file)
    await log.append(entry('after the crash'))
    await log.append(entry('later'))
    expect((await log.list()).map((e) => e.request)).toEqual(['later', 'after the crash', 'ok'])
  })

  it('skips torn or foreign lines', async () => {
    const dir = await tmp()
    const file = assistLogFile(dir)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(
      file,
      `${JSON.stringify({ ...entry('ok'), at: '2026-12-01T00:00:00Z' })}\n{"broken\nnot json\n`,
    )
    const log = new AssistLog(file)
    expect((await log.list()).map((e) => e.request)).toEqual(['ok'])
    await log.append(entry('next'))
    expect((await log.list()).map((e) => e.request)).toEqual(['next', 'ok'])
  })

  it('rejects bad input and clears', async () => {
    const dir = await tmp()
    const log = new AssistLog(assistLogFile(dir))
    expect(() => log.append(entry(''))).toThrow(/too_small|at least/i)
    expect(() => log.append(entry('x'.repeat(301)))).toThrow(/too_big|at most/i)
    await log.append(entry('a'))
    await log.clear()
    expect(await log.list()).toEqual([])
    await log.clear()
  })
})

describe('/api/assist/log', () => {
  let h: Harness | undefined
  afterEach(async () => {
    await h?.cleanup()
    h = undefined
  })

  it('needs a device token', async () => {
    h = await makeApp()
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const res = await h.app.inject({
        method,
        url: '/api/assist/log',
        remoteAddress: REMOTE,
        ...(method === 'POST' ? { payload: entry('x') } : {}),
      })
      expect(res.statusCode).toBe(401)
    }
  })

  it('appends, lists newest first, validates and clears', async () => {
    h = await makeApp()
    const post = (payload: object) =>
      h!.app.inject({ method: 'POST', url: '/api/assist/log', headers: h!.headers, payload })
    const first = await post(entry('make it pop'))
    expect(first.statusCode).toBe(201)
    expect(first.json()).toMatchObject({ request: 'make it pop', at: expect.any(String) })
    expect(
      (await post(entry('add captions', { surface: 'ask', ranker: 'keywords' }))).statusCode,
    ).toBe(201)
    // Two at once (both append; neither is lost).
    const both = await Promise.all([post(entry('one')), post(entry('two'))])
    expect(both.map((r) => r.statusCode)).toEqual([201, 201])

    expect((await post({ ...entry('x'), outcome: 'nope' })).statusCode).toBe(400)
    expect((await post(entry('x'.repeat(301)))).statusCode).toBe(400)
    expect((await post({ ...entry('x'), intents: Array(11).fill('a') })).statusCode).toBe(400)

    const list = await h.app.inject({ url: '/api/assist/log', headers: h.headers })
    expect(list.statusCode).toBe(200)
    const entries = list.json().entries as Array<{ request: string; surface: string }>
    expect(entries).toHaveLength(4)
    expect(entries.slice(2).map((e) => e.request)).toEqual(['add captions', 'make it pop'])
    expect(entries[2]!.surface).toBe('ask')
    const limited = await h.app.inject({ url: '/api/assist/log?limit=1', headers: h.headers })
    expect(limited.json().entries).toHaveLength(1)
    expect(
      await readFile(assistLogFile(h.paths.root), 'utf8').then((t) => t.split('\n').length),
    ).toBe(5)

    const del = await h.app.inject({ method: 'DELETE', url: '/api/assist/log', headers: h.headers })
    expect(del.statusCode).toBe(204)
    const after = await h.app.inject({ url: '/api/assist/log', headers: h.headers })
    expect(after.json().entries).toEqual([])
  })
})
