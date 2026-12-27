import type { Job } from '@reelforge/core'
import { expect, it } from 'vitest'
import { workOf } from '../../src/media/alive.ts'
import { exportLeft, exportTime } from '../../src/render/left.ts'

const size = (s: number) => ({ duration: s * 1e6, width: 1080, height: 1920, fps: 30 })
const made = (s: number, seconds: number): Job => ({
  id: 'j',
  kind: 'export',
  status: 'done',
  progress: 1,
  createdAt: new Date(0).toISOString(),
  startedAt: new Date(0).toISOString(),
  finishedAt: new Date(seconds * 1000).toISOString(),
  result: size(s),
})

it('knows from earlier exports what one takes, and has a guess before', () => {
  expect(exportTime([], size(10))).toBeGreaterThan(5000)
  const jobs = [made(5, 50), made(15, 80), made(10, 65), made(30, 125), made(20, 95)]
  expect(exportTime(jobs, size(10))).toBeCloseTo(65_000, -2)
  expect(exportTime(jobs, { ...size(10), width: 2160, height: 3840 })).toBeGreaterThan(120_000)
  expect(exportTime([{ ...made(5, 50), status: 'failed' }], size(10))).toBe(
    exportTime([], size(10)),
  )
})

it('follows the last saves when the app or the computer got faster, not a single odd one', () => {
  const before = [5, 10, 15, 20, 30, 10, 15, 20, 5, 10].map((s) => made(s, 10 + 2 * s))
  const faster = [10, 15].map((s) => made(s, (10 + 2 * s) * 0.65))
  expect(exportTime(before, size(10))).toBeCloseTo(30_000, -2)
  expect(exportTime([faster[0]!, ...before], size(10))).toBeCloseTo(30_000, -2)
  expect(exportTime([...faster, ...before], size(10))).toBeCloseTo(19_500, -2)
  // The first one made here says more than any guess.
  expect(exportTime([made(10, 18)], size(10))).toBeCloseTo(18_000, -2)
})

it('does not learn from exports that do not say how many pictures a second they had', () => {
  const { fps: _, ...old } = size(10)
  expect(exportTime([{ ...made(10, 90), result: old }], size(10))).toBe(exportTime([], size(10)))
})

it('knows reels of many layers by themselves: they take much longer', () => {
  const plain = [made(10, 30), made(10, 30), made(20, 45), made(20, 45), made(15, 38)]
  const paper = [made(10, 200), made(10, 210), made(20, 400), made(20, 390), made(15, 300)].map(
    (j): Job => ({ ...j, result: { ...(j.result as object), layered: true } }),
  )
  const jobs = [...plain, ...paper]
  expect(exportTime(jobs, size(10))).toBeLessThan(35_000)
  expect(exportTime(jobs, { ...size(10), layered: true })).toBeGreaterThan(180_000)
  const layered = { ...size(10), layered: true }
  expect(exportTime(plain, layered)).toBe(exportTime([], layered))
  expect(exportTime([], layered)).toBeGreaterThan(exportTime([], size(10)))
})

it('never says that nothing is left while there is work to do', () => {
  let now = 0
  const left = exportLeft(50_000, () => now)
  const told: number[] = []
  const say = (at: number, ...a: Parameters<typeof left>) => {
    now = at * 1000
    told.push(left(...a) / 1e6)
  }
  say(0)
  // The sound is measured in a moment; that says nothing about the pictures.
  for (const t of [1, 2, 3, 4, 5]) say(t)
  expect(told.at(-1)).toBeGreaterThan(40)
  // The encoder starts slowly, and speeds up.
  for (let t = 6; t <= 50; t++) {
    const done = (t - 5) / 45
    say(t, done, (50 - t) * 1000 * (t < 10 ? 6 : 1))
  }
  expect(told.at(-1)).toBeLessThanOrEqual(6)
  expect(Math.min(...told.slice(0, -5))).toBeGreaterThan(3)
  expect(Math.max(...told.slice(1).map((s, i) => s - told[i]!))).toBeLessThan(15)
})

it('moves on every second while the first picture is still to come, and says when it is late', () => {
  let now = 0
  const left = exportLeft(40_000, () => now)
  left()
  const seen: ReturnType<typeof left.shown>[] = []
  for (let t = 1; t <= 70; t++) {
    now = t * 1000
    seen.push(left.shown())
  }
  expect(seen.every((s, i) => i === 0 || s.progress > seen[i - 1]!.progress)).toBe(true)
  // Nothing is known of the pictures yet: that must not look like nearly done.
  expect(seen.at(-1)!.progress).toBeLessThan(0.5)
  expect(seen[10]!.late).toBe(false)
  expect(seen.at(-1)).toMatchObject({ late: true, eta: undefined })
  // Then the encoder says how far it is: the time is told again, and the bar follows.
  for (let t = 71; t <= 100; t++) {
    now = t * 1000
    left((t - 70) / 31, (101 - t) * 1000)
    seen.push(left.shown())
  }
  expect(seen[80]!.eta! / 1e6).toBeGreaterThan(5)
  expect(seen.at(-1)!.progress).toBeGreaterThan(0.9)
  expect(seen.every((s, i) => i === 0 || s.progress >= seen[i - 1]!.progress)).toBe(true)
})

it('does not make minutes of the first pictures when they come after the usual time', () => {
  // A save of 118 seconds. All stretches open their files first, and the first picture is done
  // after 41: by the pace until then it would take seven minutes.
  let now = 0
  const left = exportLeft(40_000, () => now)
  left()
  const told: number[] = []
  for (let t = 1; t <= 110; t++) {
    now = t * 1000
    const part = Math.min(1, Math.max(0, t - 41) / 72)
    if (part > 0) left(part, ((t - 27) * 1000 * (1 - part)) / part)
    const { eta } = left.shown()
    if (eta) told.push(eta / 1e6 / Math.max(20, 118 - t))
  }
  expect(Math.max(...told)).toBeLessThan(1.5)
})

it('does not run ahead of the pictures when the encoder stands still', () => {
  let now = 0
  const left = exportLeft(20_000, () => now)
  left()
  now = 5000
  left(0.2, 20_000)
  now = 200_000
  expect(left.shown().progress).toBeLessThanOrEqual(0.6)
})

it('counts the work of a program together with what it started', () => {
  const row = (id: number, parent: number, cpu = 0, read = 0) => ({ id, parent, cpu, read })
  const rows = [row(12, 11, 3e5), row(11, 10, 0, 2e5), row(10, 1, 1e5), row(20, 1, 9e9)]
  expect(workOf(10, rows)).toBe(6)
  expect(workOf(99, rows)).toBeUndefined()
})
