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

  // Bring a card with a text style on screen: it renders in its own face. The rail's order
  // follows the trends and not every template has a style, so that card may be far along it.
  const firstHook = rail.locator('[data-font-ready]').first()
  await firstHook.scrollIntoViewIfNeeded()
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

  // Mouse and keyboard users can page the rail without a touch gesture.
  await rail.evaluate((el) => el.scrollTo({ left: 0, behavior: 'instant' }))
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeLessThan(2)
  await page.getByRole('button', { name: 'Next templates' }).click()
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Previous templates' }).click()
  await expect.poll(() => rail.evaluate((el) => el.scrollLeft)).toBeLessThan(2)

  // And Home is still interactive.
  await page.getByRole('button', { name: 'New project' }).click()
  await expect(page.getByTestId('editor')).toBeVisible()
})

test('search reopens a saved project after a reload against the real host', async ({
  pairedPage: page,
}) => {
  const name = 'Coastal walk ' + Date.now()
  const created = await page.request.post('/api/projects', { data: { name } })
  expect(created.ok()).toBe(true)
  await page.goto('/')
  await expect(page.getByTestId('project-card').first()).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Search projects' }).click()
  await page.getByRole('searchbox').fill(name.toUpperCase())
  const cards = page.getByTestId('project-card')
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText(name)
  await cards.getByRole('link').click()
  await expect(page.getByTestId('editor')).toBeVisible()
})

// Playwright cannot route requests intercepted by a worker after page.reload().
// Keep the fixed nine-project fixture isolated from the host's real project list.
test.describe('mock library', () => {
  test.use({ serviceWorkers: 'block' })
  test('search reaches older projects and the list stays usable on compact screens', async ({
    pairedPage: page,
  }) => {
    const items = Array.from({ length: 9 }, (_, i) => ({
      id: 'project-' + i,
      name: i === 8 ? 'Coastal walk' : 'Sunday ' + i,
      duration: i === 8 ? 0 : 4_000_000,
      createdAt: new Date(2026, 1, 12 - i).toISOString(),
      updatedAt: new Date(2026, 1, 12 - i).toISOString(),
    }))
    await page.route('**/api/projects', (route) => route.fulfill({ json: items }))
    await page.goto('/')
    const cards = page.getByTestId('project-card')
    // Phones: the last reel large, then two rows of two.
    const preview = (page.viewportSize()?.width ?? 0) < 768 ? 5 : 6
    await expect(cards).toHaveCount(preview)
    await page.getByRole('button', { name: 'List view' }).click()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Grid view' })).toBeVisible()
    const search = page.getByRole('button', { name: 'Search projects' })
    await search.click()
    const field = page.getByRole('searchbox')
    await expect(field).toBeFocused()
    await field.fill('coAST')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('Coastal walk')
    await field.fill('absent')
    await expect(page.getByText('No matching projects')).toBeVisible()
    await field.press('Escape')
    await expect(search).toBeFocused()
    await expect(cards).toHaveCount(preview)
    await page.getByRole('button', { name: 'Grid view' }).click()
    await page.getByRole('button', { name: /Show all/ }).click()
    await expect(cards).toHaveCount(9)
    const sort = page.getByLabel('Sort projects')
    await sort.selectOption('title')
    await expect(cards.first()).toContainText('Coastal walk')
    await sort.selectOption('duration')
    await expect(cards.last()).toContainText('Coastal walk')
    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 640 })
      await expect
        .poll(() => page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth))
        .toBe(true)
      for (const button of [
        page.getByRole('button', { name: 'New project' }),
        page.getByTestId('auto-edit'),
        page.getByTestId('home-library'),
      ]) {
        const box = await button.boundingBox()
        expect(box?.height).toBeGreaterThanOrEqual(44)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      }
    }
  })
})

test('Home defers the library and retains selection while searching beyond the initial page', async ({
  pairedPage: page,
}) => {
  const files = Array.from({ length: 180 }, (_, i) => ({
    id: 'photo-' + i,
    kind: 'image',
    name: 'Photo ' + i + '.jpg',
    mime: 'image/jpeg',
    size: 4300,
    width: 720,
    height: 1080,
    proxy: 'ready',
    createdAt: new Date(Date.UTC(2026, 10, 28) - i * 60000).toISOString(),
  }))
  let requests = 0
  await page.route('**/api/assets', (route) => {
    requests++
    return route.fulfill({ json: files })
  })
  await page.goto('/')
  const button = page.getByTestId('home-library')
  await expect(button).toBeVisible()
  expect(requests).toBe(0)
  await button.click()
  const tiles = page.getByTestId('library-item')
  await expect(tiles.first()).toBeVisible()
  expect(await tiles.count()).toBeLessThan(files.length)
  await tiles.first().click()
  await page.getByTestId('library-search').fill('Photo 179.jpg')
  await expect(tiles).toHaveCount(1)
  await tiles.first().click()
  await expect(tiles.first()).toHaveAccessibleName('2. Photo 179.jpg')
  const order = page.getByRole('group', { name: 'Reel order' })
  await order.getByRole('button', { name: 'Move earlier' }).click()
  await expect(tiles.first()).toHaveAccessibleName('1. Photo 179.jpg')
  await page.getByTestId('library-search').clear()
  await expect(tiles.first()).toHaveAccessibleName('2. Photo 0.jpg')
  await order.getByRole('button', { name: 'Remove Photo 179.jpg' }).click()
  await expect(tiles.first()).toHaveAccessibleName('1. Photo 0.jpg')
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'true')
  expect(requests).toBe(1)
})

test('Home gives the latest populated project its own editable cover and separate menu', async ({
  pairedPage: page,
}) => {
  const name = 'A weekend in the mountains '.repeat(4)
  const files = [0, 1, 2].map((i) => ({
    id: 'p' + i,
    name: i === 1 ? name : 'Other ' + i,
    duration: i === 0 ? 0 : 7200000,
    createdAt: new Date(2026, 11, 12 - i).toISOString(),
    updatedAt: new Date(2026, 11, 12 - i).toISOString(),
  }))
  await page.route('**/api/projects', (route) => route.fulfill({ json: files }))
  await page.goto('/')
  const featured = page.getByTestId('project-card').filter({ hasText: 'Continue editing' })
  await expect(featured).toHaveCount(1)
  await expect(featured.getByRole('link')).toHaveAttribute('href', '/p/p1')
  await expect(page.getByTestId('project-card')).toHaveCount(2)
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 740 })
    await page.locator('main').evaluate((el) => (el.scrollTop = 0))
    await expect(featured).toBeInViewport({ ratio: 0.99 })
    // The main actions stay on screen; the quick tools follow the reels.
    for (const action of [
      page.getByRole('button', { name: 'New project' }),
      page.getByTestId('auto-edit'),
    ])
      await expect(action).toBeInViewport({ ratio: 0.99 })
    await page.getByTestId('home-library').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('home-library')).toBeInViewport({ ratio: 0.99 })
    for (const action of [
      page.getByRole('button', { name: 'New project' }),
      page.getByTestId('auto-edit'),
    ])
      await expect(action).toBeInViewport({ ratio: 0.99 })
    expect(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await featured.getByRole('button', { name: /Options for/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
})
test('Settings checks this device against the host without forcing a reload', async ({
  pairedPage: page,
}) => {
  let count = 0
  await page.route('**/api/health', (route) => {
    count++
    return route.fulfill({
      json: { ok: true, version: '0.1.0', web: { sha: 'different-build', date: '' } },
    })
  })
  await page.goto('/settings')
  const panel = page.getByTestId('device-update')
  await expect(panel).toContainText('ReelForge')
  await expect(panel).toContainText('different version')
  const before = count
  await panel.getByRole('button', { name: 'Check app version' }).click()
  await expect(panel.getByRole('button', { name: 'Reload app' })).toBeVisible()
  expect(count).toBeGreaterThan(before)
  await expect(page).toHaveURL(/\/settings$/)
})
