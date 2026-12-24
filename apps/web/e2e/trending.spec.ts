/**
 * Trending Now + generated templates, with the API mocked (`page.route`): the Trending tab
 * shows today's topics, sounds and hashtags with their sources; tapping a topic opens a reel
 * idea whose "Make this reel" opens Auto Edit with the topic and vibe; refresh starts a host run; Home
 * lists generated templates first with a "New today" badge; Settings shows the Trends
 * section with source status and the refresh button.
 */
import { silentWav } from './media-fixture.ts'
import type { Page } from '@playwright/test'
import { expect, test } from './throttle.ts'
import { PackManifest } from '@reelforge/core'

const template = (id: string, name: string, trendScore: number, tags: string[] = []) => ({
  id,
  name,
  trendScore,
  tags,
  slots: [{ duration: 1_000_000 }, { duration: 1_000_000 }, { duration: 2_000_000 }],
  musicHint: { title: 'Dracula — Tame Impala', bpm: 120 },
})

const manifests = [
  PackManifest.parse({
    id: 'trending-2026-11',
    version: '1.0.0',
    name: 'November',
    curatedAt: '2026-11-01',
    templates: [template('photo-dump', 'Photo Dump', 99, ['photo-dump'])],
  }),
  PackManifest.parse({
    id: 'trending-live',
    version: '2026.11.20',
    name: 'Trending today',
    curatedAt: '2026-11-20',
    templates: [template('snow-day-dump', 'Snow Day Dump', 90, ['new', 'winter'])],
  }),
]

const now = new Date().toISOString()
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const trends = {
  enabled: true,
  generatedAt: now,
  lastAttemptAt: now,
  lastError: null,
  stale: false,
  running: false,
  nextRunAt: now,
  sources: [
    {
      id: 'google-trends',
      name: 'Google Trends',
      state: 'ok',
      items: 20,
      checkedAt: minutesAgo(30),
    },
    { id: 'deezer', name: 'Deezer', state: 'ok', items: 15, checkedAt: minutesAgo(90) },
    {
      id: 'tiktok-songs',
      name: 'TikTok trending songs (Tokchart)',
      state: 'ok',
      items: 20,
      checkedAt: minutesAgo(5),
      optIn: true,
      platform: 'tiktok',
      terms: 'Off by default: Tokchart’s terms forbid scraping.',
    },
    {
      id: 'x-trends',
      name: 'X trends (trends24)',
      state: 'disabled',
      items: 0,
      off: true,
      optIn: true,
      error: 'Off (opt-in)',
      platform: 'x',
      terms: 'Off by default: trends24’s terms forbid automated retrieval.',
    },
    {
      id: 'shazam',
      name: 'Shazam Top 200',
      state: 'error',
      items: 0,
      error: 'HTTP 503 for www.shazam.com',
      optIn: true,
    },
    {
      id: 'youtube',
      name: 'YouTube',
      state: 'disabled',
      items: 0,
      error: 'Set YOUTUBE_API_KEY (free) to enable',
    },
  ],
  region: 'ALL',
  regions: [
    { code: 'ALL', weight: 1 },
    { code: 'IE', weight: 0.5 },
    { code: 'GB', weight: 0.3 },
    { code: 'US', weight: 0.2 },
  ],
  niche: null,
  niches: ['fitness', 'food', 'travel', 'gaming'],
  credits: [{ label: 'Spotify chart data via kworb.net', url: 'https://kworb.net/' }],
  topics: [
    {
      text: 'oklahoma state basketball',
      weight: 1,
      sources: ['google-trends'],
      lifecycle: 'rising',
      growth: 0.25,
      niches: [],
      platforms: ['x'],
    },
    { text: 'thanksgiving', weight: 0.5, sources: ['calendar'], niches: ['food'] },
  ],
  hashtags: ['winterphotodump', 'cozyseason'],
  formats: [{ text: 'photo dump', weight: 1, sources: ['reddit', 'youtube'] }],
  aesthetics: [],
  sounds: [
    {
      title: 'Dracula',
      artist: 'Tame Impala',
      bpm: 118,
      measured: false,
      genre: 'Alternative',
      weight: 1,
      sources: ['deezer', 'tiktok-songs', 'instagram-roundup'],
      platforms: ['tiktok', 'instagram'],
      link: 'https://www.deezer.com/search/Dracula',
      lifecycle: 'peaking',
    },
  ],
  items: [
    {
      ref: 'trending-live/snow-day-dump',
      collection: 'templates',
      name: 'Snow Day Dump',
      trend: 'photo dump',
      kind: 'format',
      createdAt: now,
      fresh: true,
    },
  ],
  ideas: [
    {
      topic: 'oklahoma state basketball',
      title: 'Game night recap',
      hooks: ['POV: you were in the arena', 'Nobody saw this coming', 'Wait for the last shot'],
      shots: ['Crowd wide shot', 'Scoreboard close-up', 'Celebration'],
      caption: 'What a night',
      hashtags: ['gameday'],
      template: 'trending-live/snow-day-dump',
    },
  ],
  llm: { used: true },
  settings: { autoPublish: false, enabledOptIn: ['tiktok-songs', 'shazam'] },
  publishAvailable: false,
  publish: null,
  ms: null,
}

const mockApi = async (page: Page, awaitingGeneration = false) => {
  const calls = {
    refresh: 0,
    ideas: [] as string[],
    queries: [] as string[],
    settings: [] as unknown[],
  }
  await page.addInitScript(() => {
    localStorage.setItem('rf.token', 'e2e-token')
    localStorage.setItem('rf.deviceId', 'e2e-device')
  })
  await page.routeWebSocket(/\/api\/events/, () => undefined)
  await page.route(/\/api\//, async (route) => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (pathname === '/api/trends' && req.method() === 'GET') {
      calls.queries.push(searchParams.toString())
      const region = searchParams.get('region') ?? 'ALL'
      const niche = searchParams.get('niche')
      const topics: Array<{ text: string; niches: string[]; [k: string]: unknown }> =
        region === 'IE'
          ? [
              {
                text: 'wales vs japan',
                weight: 1,
                sources: ['google-trends'],
                lifecycle: 'new',
                niches: [],
              },
            ]
          : trends.topics
      return json({
        ...trends,
        ...(awaitingGeneration
          ? { generatedAt: null, rerankedAt: now, running: true, items: [], ideas: [] }
          : {}),
        region,
        niche,
        topics: niche ? topics.filter((t) => t.niches.includes(niche)) : topics,
      })
    }
    if (pathname === '/api/trends/settings') {
      const body = req.postDataJSON() as Record<string, unknown>
      calls.settings.push(body)
      return json({ ...trends.settings, ...body })
    }
    if (pathname === '/api/trends/refresh') {
      calls.refresh++
      return json({ jobId: 'j1' }, 202)
    }
    if (pathname === '/api/trends/ideas') {
      const { topic } = req.postDataJSON() as { topic: string }
      calls.ideas.push(topic)
      return json({
        topic,
        title: 'Thanksgiving table',
        hooks: ['Things I wish I knew about thanksgiving'],
        shots: ['Table wide', 'Close-up'],
        caption: 'Happy thanksgiving',
        hashtags: ['thanksgiving'],
        template: 'trending-2026-11/photo-dump',
      })
    }
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/packs')
      return json({
        version: '1',
        source: 'bundled',
        index: { version: '1', updatedAt: '2026-11-20', packs: [], fonts: [] },
        manifests,
      })
    if (pathname === '/api/music/available') return json([])
    if (pathname === '/api/devices') return json([])
    if (pathname === '/api/system') return json({ version: 'e2e', toolchain: {} })
    if (['/api/projects', '/api/jobs', '/api/assets'].includes(pathname)) return json([])
    return json({ error: 'not found' }, 404)
  })
  return calls
}

test.use({ serviceWorkers: 'block' })

test('shows freshly ranked trends while the first AI pack is still generating', async ({
  page,
}) => {
  await mockApi(page, true)
  await page.goto('/trending')
  await expect(
    page.getByRole('button', { name: 'Reel idea for oklahoma state basketball' }),
  ).toBeVisible()
  await expect(page.getByTestId('trend-sounds')).toContainText('Dracula')
  await expect(page.getByTestId('trends-updated')).toContainText('Refreshing')
})

test('Trending Now: topics, sounds, idea → Make this reel, refresh', async ({ page }) => {
  const calls = await mockApi(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Trending' }).filter({ visible: true }).first().click()
  await expect(page).toHaveURL(/\/trending$/)
  // The freshness chip opens the colour key for the source dots.
  const updated = page.getByTestId('trends-updated')
  await expect(updated).toContainText('just now')
  await updated.click()
  const legend = page.getByTestId('trend-sources-legend')
  await expect(legend).toContainText('Google Trends')
  await expect(legend).toContainText('Deezer')

  const topics = page.getByTestId('trend-topics')
  await expect(topics.getByText('oklahoma state basketball')).toBeVisible()
  await expect(page.getByTestId('trend-sounds')).toContainText('Dracula')
  await expect(page.getByTestId('trend-sounds')).toContainText('~118 BPM')
  await expect(page.getByRole('link', { name: 'Listen to Dracula' })).toHaveAttribute(
    'href',
    /deezer\.com\/search/,
  )
  await expect(page.getByTestId('trend-templates')).toContainText('New today')
  await expect(page.getByTestId('trend-templates')).toContainText('from “photo dump”')

  // Cached idea from the daily run.
  await page.getByRole('button', { name: 'Reel idea for oklahoma state basketball' }).click()
  const idea = page.getByTestId('reel-idea')
  await expect(idea).toContainText('POV: you were in the arena')
  await expect(idea).toContainText('Scoreboard close-up')
  await expect(idea).toContainText('#gameday')
  await expect(idea).toContainText('Snow Day Dump')
  await idea.getByRole('button', { name: 'Make this reel' }).click()
  await expect(page).toHaveURL(/[?&]autoedit=1&topic=oklahoma\+state\+basketball&vibe=\w+/)
  await expect(page.getByRole('dialog', { name: 'New reel' })).toBeVisible()
  await expect(page.getByTestId('autoedit-template')).toContainText('Snow Day Dump')
  await expect(page.getByTestId('autoedit-hook')).toHaveValue('POV: you were in the arena')
  await page.goto('/trending')

  // The arrow on a top topic skips the idea and opens Auto Edit straight away.
  await page.getByRole('button', { name: 'Make a reel about thanksgiving' }).click()
  await expect(page).toHaveURL(/[?&]autoedit=1&topic=thanksgiving&vibe=\w+/)
  await expect(page.getByRole('dialog', { name: 'New reel' })).toBeVisible()
  expect(calls.ideas).toEqual([])
  await page.goto('/trending')

  // On-demand idea for a topic without one.
  await page.getByRole('button', { name: 'Reel idea for thanksgiving' }).click()
  await expect(page.getByTestId('reel-idea')).toContainText(
    'Things I wish I knew about thanksgiving',
  )
  expect(calls.ideas).toEqual(['thanksgiving'])
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Refresh trends' }).click()
  await expect.poll(() => calls.refresh).toBe(1)
})

test('Home lists generated templates first with a New today badge', async ({ page }) => {
  await mockApi(page)
  await page.goto('/')
  const carousel = page.getByTestId('template-carousel')
  const first = carousel.locator('li').first()
  await expect(first).toContainText('Snow Day Dump')
  await expect(first).toContainText('New today')
  await expect(first).toContainText('from “photo dump”')
  await expect(carousel.locator('li').nth(1)).toContainText('Photo Dump')
})

test('Settings → Trends: sources, refresh, publish toggle state', async ({ page }) => {
  const calls = await mockApi(page)
  await page.goto('/settings')
  // Sources and publishing live under Advanced.
  await page.getByRole('button', { name: 'Advanced' }).click()
  const sources = page.getByTestId('trend-sources')
  await expect(sources).toContainText('Google Trends')
  await expect(sources).toContainText('20 items')
  await expect(sources).toContainText('Set YOUTUBE_API_KEY')
  await expect(page.getByRole('switch', { name: 'Auto-publish trends' })).toBeDisabled()
  await page.getByRole('button', { name: 'Refresh now' }).click()
  await expect.poll(() => calls.refresh).toBe(1)
})

test('Trending: region switch, niche filter, lifecycle badges and source credits', async ({
  page,
}) => {
  const calls = await mockApi(page)
  await page.goto('/trending')
  const topics = page.getByTestId('trend-topics')
  // Rising with velocity from the sources; a peaking sound.
  await expect(topics.getByTestId('trend-lifecycle').first()).toHaveText(/Rising\s*\+25%\/day/)
  await expect(page.getByTestId('trend-sounds').getByTestId('trend-lifecycle')).toHaveText(
    'Peaking',
  )
  await expect(page.getByTestId('trend-credits')).toContainText('kworb.net')
  // Region switch asks the host for that region.
  const filters = page.getByTestId('trend-filters')
  await filters.getByRole('radio', { name: 'IE' }).click()
  await expect(topics.getByText('wales vs japan')).toBeVisible()
  await expect(topics.getByTestId('trend-lifecycle')).toHaveText('New')
  expect(calls.queries).toContain('region=IE')
  await filters.getByRole('radio', { name: 'All' }).click()
  // Niche filter.
  await filters.getByRole('button', { name: 'Food' }).click()
  await expect(topics.getByText('thanksgiving')).toBeVisible()
  await expect(topics.getByText('oklahoma state basketball')).toHaveCount(0)
  expect(calls.queries).toContain('niche=food')
})

test('Settings → Trends: switch a source off and pick niches', async ({ page }) => {
  const calls = await mockApi(page)
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Advanced' }).click()
  const deezer = page.getByRole('switch', { name: 'Use Deezer' })
  await expect(deezer).toHaveAttribute('aria-checked', 'true')
  await deezer.click()
  await expect.poll(() => calls.settings).toContainEqual({ disabledSources: ['deezer'] })
  await page.getByTestId('trend-niches').getByRole('button', { name: 'Travel' }).click()
  await expect.poll(() => calls.settings).toContainEqual({ niches: ['travel'] })
})

test('Trending: last-updated line, platform badges; Settings shows each source’s status and terms', async ({
  page,
}) => {
  const calls = await mockApi(page)
  await page.goto('/trending')
  // The newest of the daily run (the mock's generatedAt, set when the spec loaded) and the
  // sources' last successful fetches, and how many sources answer (Google Trends, Deezer,
  // TikTok). The mock's times age while the suite runs, hence the tolerant age.
  await expect(page.getByTestId('trends-freshness')).toHaveText(
    /^Last updated (just now|\d+m ago) · 3 sources$/,
  )
  const topics = page.getByTestId('trend-topics')
  await expect(topics.getByTestId('trend-platform').first()).toHaveText('Rising on X')
  const sound = page.getByTestId('trend-sounds').getByTestId('trend-platform')
  await expect(sound).toHaveText(/Trending on TikTok\s*\+1/)
  await expect(sound).toHaveAttribute('data-platform', 'tiktok')
  await expect(sound).toHaveAttribute('title', 'On TikTok, Instagram')

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Advanced' }).click()
  const tiktok = page.getByTestId('trend-source-tiktok-songs')
  await expect(tiktok).toHaveAttribute('data-state', 'ok')
  await expect(tiktok.getByTestId('trend-source-status')).toHaveText(
    /^Updated \d+ minutes ago · 20 items$/,
  )
  await expect(tiktok).toContainText('TikTok')
  await expect(tiktok).toContainText('terms forbid scraping')
  await expect(
    page.getByTestId('trend-source-shazam').getByTestId('trend-source-status'),
  ).toHaveText('Failed: HTTP 503 for www.shazam.com')
  const x = page.getByTestId('trend-source-x-trends')
  await expect(x).toContainText('Off (opt-in)')
  await expect(x).toContainText('terms forbid automated retrieval')
  // Opt-in switches add to enabledOptIn.
  const sw = page.getByRole('switch', { name: 'Use X trends (trends24)' })
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await sw.click()
  await expect
    .poll(() => calls.settings)
    .toContainEqual({ enabledOptIn: ['tiktok-songs', 'shazam', 'x-trends'] })
})

test('Chart rows use a local full title and artist match in one catalogue lookup', async ({
  page,
}) => {
  await mockApi(page)
  let lookups = 0
  await page.route('**/api/music/available', (route) => {
    lookups++
    return route.fulfill({
      json: [
        { id: 'local:one', title: 'Dracula (Live)', artist: 'Tame Impala' },
        { id: 'local:two', title: 'Dracula', artist: 'Tame Impala' },
      ],
    })
  })
  await page.goto('/trending')
  const chart = page.getByTestId('trend-sounds')
  await expect(chart).toContainText('Full track')
  await chart.getByRole('button', { name: 'Make a reel to Dracula' }).click()
  await expect(page.getByTestId('chosen-recording')).toContainText('Dracula')
  await expect(page.getByTestId('chosen-recording')).not.toContainText('Live')
  expect(lookups).toBe(1)
})

test('A missing preview still offers listening and saved audio for the reel', async ({ page }) => {
  await mockApi(page)
  await page.route(
    (u) => u.pathname === '/api/trends',
    (route) => route.fulfill({ json: { ...trends, soundPreview: true } }),
  )
  await page.route(
    (u) => u.pathname === '/api/trends/sounds/preview-info',
    (route) => route.fulfill({ json: { available: false } }),
  )
  await page.route('**/api/assets', (route) =>
    route.fulfill({
      json: [{ id: 'own', name: 'recording.mp3', kind: 'audio', duration: 30000000 }],
    }),
  )
  await page.goto('/trending')
  const chart = page.getByTestId('trend-sounds')
  await chart.getByRole('button', { name: 'Play Dracula' }).click()
  await expect(chart.getByRole('status')).toContainText('Preview unavailable')
  await expect(chart.getByRole('link', { name: 'Listen externally' })).toHaveAttribute(
    'href',
    /deezer/,
  )
  await chart.getByRole('button', { name: 'Make a reel to Dracula' }).click()
  await page.getByRole('button', { name: 'Use saved audio' }).click()
  await page.getByLabel('Saved audio', { exact: true }).selectOption('own')
  await expect(page.getByTestId('chosen-audio')).toContainText('recording.mp3')
})

test('Play a named alternative and take its full recording into Auto edit', async ({
  page,
  browserName,
}) => {
  await mockApi(page)
  await page.route('**/api/music/available', (route) =>
    route.fulfill({
      json: [
        {
          id: 'local:blue',
          title: 'Blue Road',
          artist: 'Violet',
          duration: 120000000,
          bpm: 118,
          genres: ['pop'],
          tags: [],
        },
      ],
    }),
  )
  await page.route('**/api/music/tracks/*/preview', (route) =>
    route.fulfill({ contentType: 'audio/wav', body: silentWav(12) }),
  )
  // The Windows Playwright WebKit build does not fetch audio. Observe the
  // URL given to play() there, and wait for decoded playback on Chromium.
  await page.addInitScript((webkit: boolean) => {
    window.Audio = new Proxy(window.Audio, {
      construct(Audio, args: [string?]) {
        const audio = new Audio(...args)
        const observe = () => {
          document.body.dataset.audioSrc = audio.src
        }
        if (webkit) {
          const play = audio.play.bind(audio)
          audio.play = () => {
            observe()
            return play()
          }
        } else audio.addEventListener('playing', observe, { once: true })
        return audio
      },
    })
  }, browserName === 'webkit')
  await page.goto('/trending')
  const row = page.getByTestId('chart-similar')
  await expect(row).toContainText('Similar · Blue Road · Violet')
  await row.getByRole('button', { name: 'Play Blue Road by Violet' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-audio-src', /local%3Ablue\/preview/i)
  await row.getByRole('button', { name: 'Stop Blue Road by Violet' }).click()
  await row.getByRole('button', { name: 'Use Blue Road by Violet' }).click()
  await expect(page.getByTestId('chosen-recording')).toContainText('Blue Road')
  await expect(page.getByTestId('chosen-recording')).toContainText('Violet')
})
