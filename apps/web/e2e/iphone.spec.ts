/**
 * The installed app on an iPhone 17 Pro Max (440×956 at 3x), against the real server.
 *
 * Playwright's WebKit has no on-screen keyboard, share sheet or safe areas, so the first two
 * are stood in for the way iOS reports them: the visual viewport shrinks while `innerHeight`
 * stays, and `navigator.share` refuses a tap that is too old.
 */
import type { Page } from '@playwright/test'
import { Project, reelLength } from '@reelforge/core'
import { createProject, expect, test } from './fixtures.ts'
import { openTool } from './dock.ts'
import { png } from './media-fixture.ts'

test.use({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, serviceWorkers: 'block' })
test.skip(({ browserName, isMobile }) => browserName !== 'webkit' || !isMobile, 'iPhone only')

const KEYBOARD_TOP = 560

const fakeKeyboard = (page: Page) =>
  page.addInitScript(() => {
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, scale: 1, height: innerHeight })
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
  })
const keyboard = (page: Page, height: number) =>
  page.evaluate((h) => {
    const vv = window.visualViewport as unknown as EventTarget & { height: number }
    vv.height = h
    vv.dispatchEvent(new Event('resize'))
  }, height)

const bottom = async (page: Page, testId: string) => {
  const b = await page.getByTestId(testId).boundingBox()
  return b ? b.y + b.height : Number.NaN
}

test('the keyboard leaves the field, the picture and the header in view', async ({
  pairedPage: page,
}) => {
  await fakeKeyboard(page)
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByTestId('chat-input').click()
  await keyboard(page, KEYBOARD_TOP)
  await expect.poll(() => bottom(page, 'chat-input')).toBeLessThanOrEqual(KEYBOARD_TOP)
  await expect(page.getByTestId('export-open')).toBeInViewport()
  expect((await page.getByTestId('preview-canvas').boundingBox())!.height).toBeGreaterThan(80)

  // Dismissed: the whole screen again, even if iOS still reports the old viewport.
  await page.getByTestId('chat-input').blur()
  await expect.poll(() => bottom(page, 'editor')).toBe(956)

  // A sheet's field and its actions stay above the keyboard too.
  await page.getByRole('radio', { name: 'Pro', exact: true }).click()
  await openTool(page, 'text')
  await page.getByRole('textbox').first().click()
  await keyboard(page, KEYBOARD_TOP)
  await expect.poll(() => bottom(page, 'dock-panel')).toBeLessThanOrEqual(KEYBOARD_TOP)
})

test('full screen covers the timeline controls', async ({ pairedPage: page }) => {
  await createProject(page)
  const options = page.getByTestId('timeline-options')
  const at = (await options.boundingBox())!
  await page.getByRole('button', { name: 'Full screen' }).click()
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toBeVisible()
  expect(
    await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('[data-testid="timeline-options"]'),
      [at.x + at.width / 2, at.y + at.height / 2],
    ),
  ).toBe(false)
})

test('a slow export still reaches the share sheet, with one more tap', async ({
  pairedPage: page,
}) => {
  await page.addInitScript(() => {
    let tapped = 0
    const shared: string[] = []
    addEventListener('click', () => (tapped = performance.now()), true)
    Object.assign(globalThis, { __shared: shared })
    navigator.canShare = () => true
    navigator.share = async (data?: ShareData) => {
      if (performance.now() - tapped > 400) throw new DOMException('Expired', 'NotAllowedError')
      shared.push(data?.files?.[0]?.name ?? '')
    }
  })
  let downloads = 0
  await page.route('**/api/jobs*', (r) =>
    r.fulfill({
      json: [
        {
          id: 'j_slowexport',
          kind: 'export',
          status: 'done',
          progress: 1,
          createdAt: new Date().toISOString(),
          result: { size: 200 * 1024 * 1024, duration: 60_000_000 },
        },
      ],
    }),
  )
  await page.route('**/j_slowexport/file*', async (r) => {
    if (r.request().resourceType() !== 'fetch') return r.abort()
    downloads++
    await new Promise((done) => setTimeout(done, 900))
    await r.fulfill({ contentType: 'video/mp4', body: 'video' })
  })
  await page.goto('/exports')
  const share = page.getByTestId('export-share')
  await expect(share).toHaveText('Save or share')
  await share.click()
  await expect(share).toHaveText('Ready. Tap to open')
  await share.click()
  await expect
    .poll(() => page.evaluate(() => (globalThis as { __shared?: string[] }).__shared?.length))
    .toBe(1)
  expect(downloads).toBe(1)
})

test('fields are never small enough for iOS to zoom, and large ones stay large', async ({
  page,
}) => {
  const size = (selector: string) =>
    page.locator(selector).evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))
  // The browser runs on the host, which pairs without a code: take the phone's path.
  await page.route('**/api/pair/local', (r) => r.fulfill({ status: 403, json: { error: 'off' } }))
  await page.goto('/pair')
  expect(await size('#pair-code')).toBeGreaterThanOrEqual(24)
  // Every small text class, and a field with none.
  const small = await page.evaluate(() =>
    ['text-body', 'text-small', 'text-sm', 'text-xs', 'text-label', ''].map((c) => {
      const el = document.body.appendChild(document.createElement('input'))
      el.className = c
      const px = Number.parseFloat(getComputedStyle(el).fontSize)
      el.remove()
      return px
    }),
  )
  expect(Math.min(...small)).toBeGreaterThanOrEqual(16)
})

/**
 * The editor's layout on this phone. Playwright's safe areas are always 0, so the page gets the
 * phone's own through the variables the whole app reads (src/styles.css): 62 px of island and
 * 34 px of home indicator as an app. In a Safari tab the toolbars take that height; 760 px is
 * an approximation of what they leave.
 */
const WINDOWS = [
  { name: 'home screen app', height: 956, top: 62, bottom: 34 },
  { name: 'safari tab', height: 760, top: 0, bottom: 34 },
]

/** Gives the page that window, with the phone's own safe areas. */
const inWindow = async (page: Page, w: (typeof WINDOWS)[number]) => {
  await page.setViewportSize({ width: 440, height: w.height })
  await page.addInitScript(({ top, bottom }) => {
    const style = document.createElement('style')
    style.textContent = `:root{--rf-safe-top:${top}px;--rf-safe-bottom:${bottom}px}`
    const add = () => document.head.append(style)
    if (document.head) add()
    else addEventListener('DOMContentLoaded', add)
  }, w)
}

/** Everything that breaks a layout rule: cut labels, small targets, things under the bars. */
const problems = (page: Page, safe: { top: number; bottom: number }) =>
  page.evaluate(
    ({ top, bottom }) => {
      const out: string[] = []
      if (document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls sideways')
      const shown = (el: Element) =>
        el.checkVisibility({ opacityProperty: true }) && !el.closest('[inert],[aria-hidden=true]')
      const name = (el: Element) =>
        el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? el.tagName
      // The clips, their handles and the ruler are drawn to scale; they are not buttons to size.
      const drawn = '[data-testid=timeline], [data-testid=shot-strip]'
      for (const el of document.querySelectorAll('button, a[href], [role=radio], textarea')) {
        if (!shown(el) || el.closest(drawn)) continue
        const r = el.getBoundingClientRect()
        const x = r.x + r.width / 2
        const y = r.y + r.height / 2
        const hit = (dx: number, dy: number) => {
          const h = document.elementFromPoint(x + dx, y + dy)
          return !!h && (h === el || el.contains(h))
        }
        // Scrolled away inside its list or behind a sheet.
        if (!hit(0, 0)) continue
        // The island ends 11 px above the end of the area it reserves.
        if (r.top < top - 11) out.push(`under the island: ${name(el)}`)
        if (r.bottom > innerHeight - bottom + 10) out.push(`under the home bar: ${name(el)}`)
        // Half scrolled out of a row or list is not a small target.
        let whole = true
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (getComputedStyle(p).overflow === 'visible') continue
          const box = p.getBoundingClientRect()
          whole &&= r.left >= box.left && r.right <= box.right
          whole &&= r.top >= box.top && r.bottom <= box.bottom
        }
        if (whole && !(hit(-21, 0) && hit(21, 0) && hit(0, -21) && hit(0, 21)))
          out.push(`smaller than 44 px: ${name(el)}`)
      }
      // The labels of the tool rows are whole.
      for (const el of document.querySelectorAll(
        '[role=toolbar] button, [aria-label=Shortcuts] button',
      )) {
        const label = el.querySelector('span:last-child')
        if (!shown(el) || !label) continue
        const r = el.getBoundingClientRect()
        const inView = r.right > 1 && r.left < innerWidth - 1
        const row = el.parentElement!.closest('.overflow-x-auto')?.getBoundingClientRect()
        if (!inView || (row && (r.left >= row.right - 1 || r.right <= row.left + 1))) continue
        if (label.scrollWidth > label.clientWidth + 1 && label.clientWidth > 0)
          out.push(`cut off: ${name(el)}`)
        if (row && (r.left < row.left - 1 || r.right > row.right + 1))
          out.push(`half in view: ${name(el)}`)
      }
      return [...new Set(out)]
    },
    { top: safe.top, bottom: safe.bottom },
  )

/** Adds `n` pictures from the chat's "+"; in AI mode they go straight onto the timeline. */
const addPictures = async (page: Page, n: number) => {
  await page.getByTestId('chat-add').click()
  await page.getByTestId('library-upload').setInputFiles(
    Array.from({ length: n }, (_, i) => ({
      name: `layout-${Date.now()}-${i}.png`,
      mimeType: 'image/png',
      buffer: png(90 + i, 160, [60 + 40 * i, 120, 160]),
    })),
  )
  await expect(page.getByTestId('shot-strip').getByRole('button')).toHaveCount(n, {
    timeout: 60_000,
  })
  const library = page.getByRole('region', { name: 'Media' })
  if (await library.isVisible()) await page.keyboard.press('Escape')
  await expect(library).toBeHidden()
}

for (const w of WINDOWS)
  test(`the picture leads and nothing is cut, covered or cramped: ${w.name}`, async ({
    pairedPage: page,
  }) => {
    await inWindow(page, w)
    /** Width of the picture as a share of the screen. */
    const share = async () => (await page.getByTestId('preview-canvas').boundingBox())!.width / 440
    const check = async (least: number) => {
      await expect.poll(share).toBeGreaterThanOrEqual(least)
      await expect.poll(() => problems(page, w)).toEqual([])
    }

    await createProject(page)
    await page.getByRole('radio', { name: 'AI', exact: true }).click()
    await addPictures(page, 4)
    await expect(page.getByRole('button', { name: 'Edit my reel' })).toBeVisible()
    await check(0.6)
    // The message field ends right above the home bar.
    expect(await bottom(page, 'chat-input')).toBeGreaterThan(w.height - w.bottom - 16)

    // A conversation takes some room, a panel no more than leaves the picture 45 %.
    await page.getByTestId('chat-input').fill('make it 5 seconds')
    await page.getByTestId('chat-send').click()
    await expect(page.getByTestId('chat-reply').first()).toBeVisible()
    await check(0.45)
    await page.getByTestId('chat-tool-length').click()
    await check(0.45)
    await page.getByTestId('chat-tool-length').click()
    await page.getByTestId('chat-tool-auto-edit').click()
    await check(0.45)
    await page.getByTestId('chat-tool-auto-edit').click()

    await page.getByRole('radio', { name: 'Pro', exact: true }).click()
    await check(0.6)
    // The clip tools, then every tool.
    await page.getByTestId('shot-strip').waitFor({ state: 'hidden' })
    const rail = page.getByRole('toolbar', { name: 'Tools' })
    const done = rail.getByRole('button', { name: 'Done' })
    if (await done.isVisible()) await done.click()
    await check(0.6)
    for (const tool of ['captions', 'effects', 'ai']) {
      await openTool(page, tool)
      await expect(page.getByTestId('dock-panel')).toBeVisible()
      await check(0.45)
      await page.getByTestId('sheet-done').click()
      await expect(page.getByTestId('dock-panel')).toHaveCount(0)
    }
  })

test('a docked panel can be pulled taller and scrolls inside itself', async ({
  pairedPage: page,
}) => {
  await createProject(page)
  await openTool(page, 'captions')
  const panel = page.getByTestId('dock-panel')
  const height = async () => (await panel.boundingBox())?.height ?? 0
  await expect.poll(height).toBeGreaterThan(200)
  const rest = await height()
  await panel.getByTestId('sheet-handle').click()
  await expect.poll(height).toBeGreaterThan(rest + 80)
  await expect(page.getByTestId('preview-canvas')).toBeInViewport()
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0)
})

test('Edit my reel uses the length and style chosen in the tray', async ({ pairedPage: page }) => {
  const id = await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await addPictures(page, 4)
  const row = page.getByTestId('autoedit-options')
  await expect(row).toHaveText('15 s · Natural')
  await row.click()
  const tray = page.getByTestId('chat-tray')
  await tray.getByRole('radio', { name: '10 s', exact: true }).click()
  await tray.getByRole('radio', { name: 'Cinematic', exact: true }).click()
  await tray.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(tray).toBeHidden()
  await expect(row).toHaveText('10 s · Cinematic')

  await page.getByRole('button', { name: 'Edit my reel' }).click()
  await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 60_000 })
  await expect
    .poll(async () =>
      reelLength(Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())),
    )
    .toBe(10_000_000)
  await expect(page.getByTestId('autoedit-style')).toHaveText('Cinematic')
})

for (const w of WINDOWS)
  test(`Home starts with the reels, the main actions in thumb reach: ${w.name}`, async ({
    pairedPage: page,
  }) => {
    await inWindow(page, w)
    await createProject(page)
    await page.getByRole('radio', { name: 'AI', exact: true }).click()
    await addPictures(page, 2)
    await page.goto('/')
    await expect(page.getByTestId('project-card').first()).toBeVisible()
    const cover = (await page.getByTestId('project-card').first().boundingBox())!
    expect(cover.y).toBeLessThan(w.height * 0.25)
    expect(cover.width).toBeGreaterThan(380)
    // Both actions are in the lowest quarter, and stay there while the page scrolls.
    const top = async () => (await page.getByTestId('auto-edit').boundingBox())!.y
    const rest = await top()
    expect(rest).toBeGreaterThan(w.height * 0.75)
    await expect.poll(() => problems(page, w)).toEqual([])
    await page.locator('main').evaluate((m) => (m.scrollTop = m.scrollHeight))
    expect(await top()).toBe(rest)
    await expect(page.getByRole('button', { name: 'New project' })).toBeInViewport()
    for (const path of ['/exports', '/settings']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect.poll(() => problems(page, w)).toEqual([])
    }
  })

test('the clock stays readable: a black strip behind it in both themes, as an app only', async ({
  pairedPage: page,
}) => {
  const strip = () =>
    page.evaluate(() => {
      const s = getComputedStyle(document.documentElement, '::before')
      return s.content === 'none' ? null : { height: s.height, color: s.backgroundColor }
    })
  await inWindow(page, WINDOWS[0]!)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await strip()).toBeNull()

  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.reload()
  await expect.poll(strip).toEqual({ height: '56px', color: 'rgb(0, 0, 0)' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await strip()).toEqual({ height: '56px', color: 'rgb(0, 0, 0)' })
})

test('a device that is not set up gets a row of its own that covers nothing', async ({
  pairedPage: page,
}) => {
  await inWindow(page, WINDOWS[0]!)
  // The check that runs once after pairing; live updates that never open are a blocking problem.
  await page.addInitScript(() => localStorage.setItem('rf.checkAfterPair', '1'))
  await page.routeWebSocket(/\/api\//, (ws) => ws.close())
  await page.goto('/')
  const notice = page.getByTestId('notice')
  await expect(notice).toBeVisible({ timeout: 40_000 })
  const row = (await notice.boundingBox())!
  const title = (await page.getByRole('heading', { level: 1 }).boundingBox())!
  expect(row.y).toBeGreaterThanOrEqual(title.y + title.height)
  const next = await notice.evaluate((n) => n.nextElementSibling!.getBoundingClientRect().top)
  expect(next).toBeGreaterThanOrEqual(row.y + row.height)
  await notice.getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice).toBeHidden()
})

test('a finished export shows its first picture in 9:16 and both ways on', async ({
  pairedPage: page,
}) => {
  await inWindow(page, WINDOWS[0]!)
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await addPictures(page, 2)
  await page.getByTestId('export-open').click()
  await page.getByRole('radio', { name: '720p' }).click()
  await page.getByTestId('export-start').click()
  const done = page.getByTestId('export-done')
  await expect(done).toBeVisible({ timeout: 90_000 })
  // Seen before the video has loaded: a picture, not a black box.
  const player = done.locator('video')
  const poster = await player.evaluate(async (v: HTMLVideoElement) => {
    const img = new Image()
    img.src = v.poster
    await img.decode()
    return img.naturalWidth
  })
  expect(poster).toBeGreaterThan(0)
  const box = (await player.boundingBox())!
  expect(box.width / box.height).toBeCloseTo(9 / 16, 1)
  expect(box.height).toBeGreaterThan(380)
  await expect(page.getByRole('button', { name: 'New export' })).toBeInViewport()
  await page.getByTestId('export-back-to-edit').click()
  await expect(done).toBeHidden()
})

test('as a Home Screen app the page is as tall as the screen and never scrolls', async ({
  pairedPage: page,
}) => {
  await inWindow(page, WINDOWS[0]!)
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-ios-app', '')
  const size = () =>
    page.evaluate(() => {
      scrollTo(0, 200)
      const tall = (el: Element) => Math.round(el.getBoundingClientRect().height)
      const root = document.getElementById('root')!
      return { page: tall(document.documentElement), app: tall(root), scrolled: scrollY }
    })
  await expect.poll(size).toEqual({ page: 956, app: 956, scrolled: 0 })
  // iOS leaves the window one status bar short, here 62 px: the page is still the whole screen.
  // (Playwright's 100lvh is the window, so the screen's height is put in its place.)
  await page.setViewportSize({ width: 440, height: 894 })
  const rule = await page.evaluate(() => {
    const rules = [...document.styleSheets].flatMap((s) => [...s.cssRules])
    const text = rules.map((r) => r.cssText).join('\n')
    return /html\[data-ios-app\][^{]*\{[^}]*height:\s*(min\([^;]*100lvh[^;]*)/.exec(text)?.[1]
  })
  expect(rule).toBeTruthy()
  await page.addStyleTag({
    content: `html[data-ios-app]{height:${rule!.replace('100lvh', '956px')} !important}`,
  })
  await expect.poll(async () => (await size()).app).toBe(956)
})
