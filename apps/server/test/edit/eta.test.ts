import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { migrate } from '../../src/db/migrations.ts'
import { Countdown, fit, Timings } from '../../src/reels/eta.ts'

const open = () => {
  const db = new DatabaseSync(':memory:')
  migrate(db)
  return new Timings(db)
}

describe('what work takes on this computer', () => {
  it('learns base and size, and one odd measurement does not move it', () => {
    const t = open()
    for (const s of [2, 5, 10, 20, 30, 60]) t.record('proxy', s, 2000 + 100 * s)
    t.record('proxy', 10, 240_000)
    expect(t.expect('proxy', 40)).toBeGreaterThan(5500)
    expect(t.expect('proxy', 40)).toBeLessThan(6800)
  })

  it('has a guess before anything was measured, and leaves it step by step', () => {
    const t = open()
    const guess = t.expect('matte', 0)
    expect(guess).toBeGreaterThan(0)
    t.record('matte', 0, 20_000)
    const once = t.expect('matte', 0)
    expect(once).toBeGreaterThan(guess)
    expect(once).toBeLessThan(20_000)
    for (let i = 0; i < 5; i++) t.record('matte', 0, 20_000)
    expect(t.expect('matte', 0)).toBe(20_000)
  })

  it('keeps only the latest: a new computer is known after some reels', () => {
    const t = open()
    for (let i = 0; i < 60; i++) t.record('head', 0, 9000)
    for (let i = 0; i < 60; i++) t.record('head', 0, 1000)
    expect(t.expect('head', 0)).toBe(1000)
  })

  it('work that is not done quickly takes as long as the slow ones did', () => {
    const t = open()
    // Songs: most are on the host already, the others have to be downloaded.
    for (const ms of [500, 500, 600, 500, 40_000, 500, 44_000, 600, 42_000]) t.record('song', 0, ms)
    expect(t.left('song', 0, 0)).toBeLessThan(1000)
    expect(t.left('song', 0, 2000)).toBe(40_000)
    expect(t.left('song', 0, 60_000)).toBeGreaterThan(10_000)
  })

  it('a slow moment of the computer counts at once, and is forgotten again', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db)
    let now = 0
    const t = new Timings(db, () => now)
    const job = (ms: number) =>
      t.learn(
        {
          id: 'j',
          kind: 'thumbnails',
          status: 'done',
          progress: 1,
          createdAt: new Date(0).toISOString(),
          startedAt: new Date(0).toISOString(),
          finishedAt: new Date(ms).toISOString(),
        },
        0,
      )
    for (let i = 0; i < 20; i++) job(1000)
    expect(t.pace()).toBe(1)
    for (let i = 0; i < 4; i++) job(3000)
    expect(t.pace()).toBeGreaterThan(2)
    now = 120_000
    expect(t.pace()).toBe(1)
  })

  it('long work says more about the computer than short work', () => {
    const t = open()
    for (let i = 0; i < 8; i++) {
      t.record('thumbnails', 0, 6000)
      t.record('probe', 0, 600)
    }
    const at = (ms: number) => new Date(ms).toISOString()
    const job = {
      id: 'j',
      status: 'done',
      progress: 1,
      createdAt: at(0),
      startedAt: at(0),
    } as const
    for (let i = 0; i < 2; i++)
      t.learn({ ...job, kind: 'thumbnails', finishedAt: at(12_000) }, 0, 'thumbnails')
    for (let i = 0; i < 4; i++) t.learn({ ...job, kind: 'probe', finishedAt: at(600) }, 0)
    expect(t.pace()).toBeCloseTo(2, 1)
  })

  it('a song and a video are remembered apart', () => {
    const t = open()
    const at = (ms: number) => new Date(ms).toISOString()
    const job = { id: 'j', kind: 'proxy', status: 'done', progress: 1, createdAt: at(0) } as const
    for (let i = 0; i < 8; i++) {
      t.learn({ ...job, startedAt: at(0), finishedAt: at(4000) }, 180, 'proxy:audio')
      t.learn({ ...job, startedAt: at(0), finishedAt: at(40_000) }, 180)
    }
    expect(t.expect('proxy:audio', 180)).toBe(4000)
    expect(t.expect('proxy', 180)).toBe(40_000)
  })

  it('a longer video never counts as quicker', () => {
    expect(
      fit(
        [1, 2, 3, 4, 5, 6].map((size) => ({ size, ms: 9000 - 1000 * size })),
        [0, 0],
      )[1],
    ).toBe(0)
  })
})

describe('the countdown', () => {
  /** Tells `left(t)` every second and gives what was said. */
  const run = (seconds: number, left: (t: number) => number) => {
    let now = 0
    const c = new Countdown(() => now)
    return Array.from({ length: seconds }, (_, t) => {
      now = t * 1000
      return c.tell(left(t) * 1000)
    })
  }

  it('does not jump when the estimates do', () => {
    // 60 s of work, guessed wrong by up to a third either way from one second to the next.
    const said = run(60, (t) => (60 - t) * (1 + 0.33 * Math.sin(t * 2.1))).map((x) => x.eta)
    for (let i = 1; i < said.length; i++) {
      expect(said[i]! - said[i - 1]!).toBeLessThanOrEqual(1)
      expect(said[i - 1]! - said[i]!).toBeLessThanOrEqual(6)
    }
    expect(said.at(-1)!).toBeLessThanOrEqual(5)
  })

  it('follows when the work turns out to be twice as much', () => {
    const said = run(60, (t) => (t < 10 ? 30 - t : 90 - t)).map((x) => x.eta)
    expect(said[25]).toBeGreaterThan(50)
    for (let i = 1; i < said.length; i++) expect(said[i]! - said[i - 1]!).toBeLessThanOrEqual(16)
  })

  it('says when it is overdue, and not before', () => {
    const said = run(70, () => 20)
    expect(said[25]!.late).toBe(false)
    expect(said[50]!.late).toBe(true)
  })

  it('says so when the time that was told is up, and does not take it back', () => {
    // The estimate runs out after 10 s and stays at next to nothing.
    const said = run(30, (t) => Math.max(1, 10 - t))
    expect(said[8]!.late).toBe(false)
    expect(said[16]!.late).toBe(true)
    expect(said.at(-1)!.late).toBe(true)
  })

  it('gets on, never back, and is not done before it is', () => {
    const p = run(60, (t) => Math.max(2, 40 - t)).map((x) => x.progress)
    for (let i = 1; i < p.length; i++) expect(p[i]! - p[i - 1]!).toBeGreaterThanOrEqual(-0.001)
    expect(p.at(-1)).toBeLessThan(1)
  })
})
