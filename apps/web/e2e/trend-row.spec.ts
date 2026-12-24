/**
 * Trends offered in the chat, on a mocked API: shown for the pictures of this reel right after
 * importing, one tap makes the reel that way, another re-cuts it, and no picture goes missing.
 */
import { Asset, mainTrackLayout, Project, sec, type TrendRecipe } from '@reelforge/core'
import type { Page } from '@playwright/test'
import { expect, test } from './throttle.ts'

const ID = 'trend-e2e'
const NOW = '2026-01-01T00:00:00.000Z'
const PICTURES = Array.from({ length: 9 }, (_, i) => `p${i + 1}`)
const seen = new Date(Date.now() - 2 * 86_400_000).toISOString()

const recipe = (
  id: string,
  name: string,
  over: { pacing: TrendRecipe['pacing']; suits?: object },
) => ({
  v: 1,
  id,
  name,
  platforms: ['instagram'],
  firstSeen: seen,
  lastSeen: seen,
  rising: 0.3,
  bpm: [112, 128],
  pacing: over.pacing,
  text: 'none',
  suits: { kind: 'any', count: [6, 14], ...over.suits },
  evidence: [{ source: 'New Engen', url: 'https://newengen.com/x/', date: seen }],
})
const RECIPES = [
  recipe('photo-tunnel', 'Photo Tunnel', {
    pacing: [{ part: 'build', share: 1, beats: [2], techniques: ['zoom-through'] }],
  }),
  recipe('market-day', 'Market Day', {
    pacing: [
      { part: 'open', share: 0.3, beats: [5], techniques: [] },
      { part: 'peak', share: 0.4, beats: [1, 1, 2], techniques: [] },
      { part: 'close', share: 0.3, beats: [6], techniques: [] },
    ],
    suits: { subjects: ['food'] },
  }),
  // Not for these pictures, and one this app cannot read.
  recipe('festive', 'Festive Reveal', {
    pacing: [{ part: 'build', share: 1, beats: [2], techniques: [] }],
    suits: { needs: ['christmas'] },
  }),
  { v: 99, id: 'from-later' },
]

const picture = (id: string) =>
  Asset.parse({
    id,
    kind: 'image',
    name: `${id}.jpg`,
    size: 1000,
    mime: 'image/jpeg',
    createdAt: NOW,
    width: 1080,
    height: 1440,
    proxy: 'not-needed',
    thumbnails: 'ready',
    waveform: 'not-needed',
    sceneHint: 'food',
  })

const project = Project.parse({
  id: ID,
  name: 'Lunch',
  createdAt: NOW,
  updatedAt: NOW,
  revision: 1,
  tracks: [
    {
      id: 'main',
      kind: 'main',
      clips: PICTURES.map((assetId, i) => ({
        id: `c${i}`,
        type: 'image',
        assetId,
        start: sec(3 * i),
        duration: sec(3),
      })),
    },
    { id: 'text', kind: 'text', clips: [] },
    { id: 'audio', kind: 'audio', clips: [] },
  ],
})

const mockApi = async (page: Page, recipes: unknown[]): Promise<Project[]> => {
  const saves: Project[] = []
  const assets = PICTURES.map(picture)
  let revision = 1
  await page.addInitScript(() => {
    localStorage.setItem('rf.token', 'e2e-token')
    localStorage.setItem('rf.deviceId', 'e2e-device')
    localStorage.setItem('rf.editorMode', 'ai')
  })
  await page.routeWebSocket(/\/api\/events/, () => undefined)
  await page.route(/\/api\//, async (route) => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/system') return json({ version: 'e2e', toolchain: {} })
    if (pathname === '/api/packs')
      return json({ index: { version: '1', updatedAt: NOW, packs: [], fonts: [] }, manifests: [] })
    if (pathname === '/api/trends') return json({ enabled: true, rerankedAt: NOW, recipes })
    if (pathname === '/api/projects') return json([])
    if (pathname === `/api/projects/${ID}`) {
      if (req.method() !== 'PUT') return json({ ...project, revision })
      saves.push((req.postDataJSON() as { project: Project }).project)
      return json({ revision: ++revision })
    }
    if (pathname === '/api/assets') return json(assets)
    const asset = /^\/api\/assets\/([^/]+)$/.exec(pathname)
    if (asset) return json(assets.find((a) => a.id === asset[1]))
    if (pathname === '/api/jobs' && req.method() === 'POST') {
      const { kind } = req.postDataJSON() as { kind: string }
      const moments = PICTURES.map((assetId) => ({
        assetId,
        start: 0,
        end: sec(1.6),
        role: 'value',
        reason: '',
      }))
      const result =
        kind === 'highlights'
          ? { ranker: 'heuristic', variants: [{ id: 'story', label: 'Story', moments }] }
          : {}
      return json({ id: `j-${kind}`, kind, status: 'done', progress: 1, createdAt: NOW, result })
    }
    if (pathname === '/api/jobs') return json([])
    return json({ error: 'not found' }, 404)
  })
  return saves
}

const shots = (p: Project | undefined) =>
  (p?.tracks.find((t) => t.kind === 'main')?.clips ?? []) as Array<{
    assetId: string
    duration: number
    transitionIn?: { type: string }
  }>

test.use({ serviceWorkers: 'block' })

// A phone under 800 px tall hides the row after the edit (Undo brings it back).
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 956 })
})

test('one tap makes the reel the way a trend is cut, another re-cuts it', async ({ page }) => {
  const saves = await mockApi(page, RECIPES)
  await page.goto(`/p/${ID}`)
  await expect(page.getByTestId('reel-chat')).toBeVisible()
  const picks = page.getByTestId('trend-pick')
  // The one made for food first; what does not suit or cannot be read is not offered.
  await expect(picks).toHaveCount(2)
  await expect(picks.first()).toContainText('Market Day')
  await expect(picks.first()).toContainText('Mostly food')

  await picks.first().click()
  await expect(picks.first()).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  const all = () =>
    shots(saves.at(-1))
      .map((c) => c.assetId)
      .toSorted()
  const length = () => {
    const reel = saves.at(-1)
    return reel ? mainTrackLayout(reel).at(-1)?.end : undefined
  }
  await expect.poll(all).toEqual(PICTURES)
  expect(length()).toBe(sec(15))
  const first = shots(saves.at(-1)).map((c) => c.duration)
  expect(first[0]).toBeGreaterThan(first[1]!)

  const tunnel = picks.filter({ hasText: 'Photo Tunnel' })
  await tunnel.click()
  await expect(tunnel).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => shots(saves.at(-1)).filter((c) => c.transitionIn?.type === 'zoomin').length)
    .toBe(8)
  expect(all()).toEqual(PICTURES)
  expect(length()).toBe(sec(15))
  // Again: back to the cut before.
  await tunnel.click()
  await expect(picks.first()).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => shots(saves.at(-1)).map((c) => c.duration)).toEqual(first)
})

test('without a trend that fits, nothing is offered', async ({ page }) => {
  await mockApi(page, RECIPES.slice(2))
  await page.goto(`/p/${ID}`)
  await expect(page.getByTestId('reel-chat')).toBeVisible()
  await expect(page.getByTestId('chat-first-edit')).toBeVisible()
  await expect(page.getByTestId('trend-row')).toHaveCount(0)
})
