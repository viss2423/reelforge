/**
 * Home's opening cost against the real server and the repo's packs (44 templates over 15
 * font families): template cards load their caption font only once they come near the
 * viewport, two at a time, and the page keeps producing frames (a rail of backdrop-blurred
 * chips once stopped WebKit's rendering entirely on software-rendered CI runners).
 */
import { expect, test } from './fixtures.ts'

const FONT = '/api/packs/files/fonts/'

/** Resolves after `n` animation frames; rejects when rendering has stalled. */
const frames = (n: number) =>
  new Promise<number>((resolve, reject) => {
    const t0 = performance.now()
    let seen = 0
    const tick = () => {
      if (++seen >= n) resolve(performance.now() - t0)
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    setTimeout(() => reject(new Error(`only ${seen}/${n} frames in 5 s`)), 5_000)
  })

test('template fonts load lazily, a couple at a time, and Home keeps rendering', async ({
  pairedPage: page,
}) => {
  const requested: string[] = []
  let inFlight = 0
  let maxInFlight = 0
  const done = (url: string) => {
    if (url.includes(FONT)) inFlight--
  }
  page.on('request', (r) => {
    if (!r.url().includes(FONT)) return
    requested.push(decodeURIComponent(r.url().split(FONT)[1]!))
    maxInFlight = Math.max(maxInFlight, ++inFlight)
  })
  page.on('requestfinished', (r) => done(r.url()))
  page.on('requestfailed', (r) => done(r.url()))

  await page.goto('/')
  const rail = page.getByTestId('template-carousel')
  await expect(rail.getByRole('button', { name: /^Use template / }).first()).toBeAttached()
  const cards = await rail.getByRole('button', { name: /^Use template / }).count()
  expect(cards).toBeGreaterThan(10)

  // Rendering keeps going with the whole rail laid out.
  await page.evaluate(frames, 10)
  // The chips over every card are plain scrims, not backdrop-filter layers.
  const blurred = await rail.evaluate(
    (el) =>
      [...el.querySelectorAll('*')].filter((n) => {
        const s = getComputedStyle(n)
        const f = s.backdropFilter || s.getPropertyValue('-webkit-backdrop-filter')
        return f && f !== 'none'
      }).length,
  )
  expect(blurred).toBe(0)

  // Bring the rail on screen: the first card renders in its own face.
  await rail.scrollIntoViewIfNeeded()
  const firstHook = rail.locator('[data-font-ready]').first()
  await expect(firstHook).toHaveAttribute('data-font-ready', 'true')
  await page.evaluate(frames, 10)

  // Only faces of cards near the viewport were fetched, never more than two at once.
  const nearFamilies = await rail.evaluate((el) => {
    const margin = 200
    const vw = window.innerWidth
    const vh = window.innerHeight
    const fams = new Set<string>()
    for (const n of el.querySelectorAll<HTMLElement>('[data-font-ready="true"]')) {
      const r = n.getBoundingClientRect()
      if (r.right < -margin || r.left > vw + margin || r.bottom < -margin || r.top > vh + margin)
        continue
      fams.add(getComputedStyle(n).fontFamily.split(',')[0]!.replaceAll('"', '').trim())
    }
    return fams.size
  })
  expect(requested.length).toBeGreaterThan(0)
  expect(new Set(requested).size).toBe(requested.length)
  expect(requested.length).toBeLessThanOrEqual(nearFamilies + 2)
  expect(requested.length).toBeLessThan(15)
  expect(maxInFlight).toBeLessThanOrEqual(2)

  // And Home is still interactive.
  await page.getByRole('button', { name: 'New project' }).click()
  await expect(page.getByTestId('editor')).toBeVisible()
})
