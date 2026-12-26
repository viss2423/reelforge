/**
 * Songs in real browsers on every form factor, with the API mocked (`page.route`): the Songs tab
 * searches, plays and adds a song from its chorus with a beat grid; CC BY credits appear in the
 * export dialog; the template's song is copyable; a trending song is cut to and its name copied,
 * or a free song like it is added; previews play the official clip with the reel, and the
 * export then defaults to "No music"; a new reel gets a song from the same list.
 */
import { silentWav } from './media-fixture.ts'
import type { Page } from '@playwright/test'
import { expect, test } from './throttle.ts'
import { Asset, Project, sec, type MusicSuggestResult, type RankedTrack } from '@reelforge/core'

const PROJECT_ID = 'music-e2e'

const video = Asset.parse({
  id: 'a1',
  kind: 'video',
  name: 'clip.mp4',
  size: 1000,
  mime: 'video/mp4',
  createdAt: '2026-01-01T00:00:00.000Z',
  duration: sec(20),
  width: 1080,
  height: 1920,
  hasVideo: true,
  hasAudio: false,
  proxy: 'ready',
})

const musicAsset = Asset.parse({
  id: 'm1',
  kind: 'audio',
  name: 'DJ X - Night Drive.mp3',
  size: 5000,
  mime: 'audio/mpeg',
  createdAt: '2026-01-01T00:00:00.000Z',
  duration: sec(90),
  hasAudio: true,
  proxy: 'not-needed',
  waveform: 'not-needed',
  beats: [sec(30), sec(30.5), sec(31), sec(31.5), sec(32)],
  music: {
    source: 'openverse',
    trackId: 'openverse:night',
    title: 'Night Drive',
    artist: 'DJ X',
    licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
    attribution: '"Night Drive" by DJ X · CC BY 4.0',
    bpm: 120,
    section: { start: sec(30), end: sec(40) },
    downbeats: [sec(30)],
  },
})

const track = (id: string, title: string, over: Partial<RankedTrack> = {}): RankedTrack => ({
  id,
  source: 'openverse',
  title,
  artist: 'DJ X',
  licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
  duration: sec(90),
  tags: [],
  genres: [],
  cached: true,
  analyzed: true,
  bpm: 120,
  attribution: `"${title}" by DJ X · CC BY 4.0`,
  score: 0.9,
  reasons: ['upbeat', '120 BPM'],
  ...over,
})

const project = Project.parse({
  id: PROJECT_ID,
  name: 'Music e2e',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  revision: 1,
  templateRef: 'trend/fast',
  tracks: [
    {
      id: 'main',
      kind: 'main',
      clips: [0, 1, 2, 3].map((i) => ({
        id: `m${i}`,
        type: 'video',
        assetId: 'a1',
        start: sec(i * 2),
        duration: sec(2),
        in: sec(i * 2),
      })),
    },
    { id: 'text', kind: 'text', clips: [] },
    { id: 'audio', kind: 'audio', clips: [] },
  ],
})

interface Mock {
  searches: Record<string, string>[]
  saves: Project[]
  suggestBodies: Array<Record<string, unknown>>
  imports: Array<Record<string, unknown>>
  jobs: Array<Record<string, unknown>>
  previews: string[]
}

const trends = {
  enabled: true,
  generatedAt: '2026-11-26T06:00:00.000Z',
  lastError: null,
  stale: false,
  running: false,
  nextRunAt: null,
  sources: [],
  topics: [],
  hashtags: [],
  formats: [],
  aesthetics: [],
  sounds: [
    {
      title: 'Club Hit',
      artist: 'DJ Y',
      bpm: 126,
      measured: true,
      weight: 1,
      sources: ['deezer'],
      link: 'https://www.deezer.com/search/club',
      genre: 'Dance',
      mood: 'energetic',
      energy: 0.85,
      firstSeen: '2026-11-26T06:00:00.000Z',
      fresh: true,
    },
    {
      title: 'Rare Song',
      bpm: 90,
      measured: false,
      weight: 0.5,
      sources: ['apple-music'],
      link: 'https://www.deezer.com/search/rare',
      fresh: false,
    },
  ],
  items: [],
  ideas: [],
  llm: { used: false },
  settings: { autoPublish: false },
  publishAvailable: false,
  soundPreview: true,
  publish: null,
}

const mockApi = async (page: Page): Promise<Mock> => {
  const mock: Mock = {
    searches: [],
    saves: [],
    suggestBodies: [],
    imports: [],
    jobs: [],
    previews: [],
  }
  let revision = project.revision
  await page.addInitScript(() => {
    localStorage.setItem('rf.token', 'e2e-token')
    localStorage.setItem('rf.deviceId', 'e2e-device')
    // The clipboard is not available to headless pages without permissions.
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (t: string) => (
          ((window as { __copied?: string }).__copied = t),
          Promise.resolve()
        ),
      },
    })
  })
  await page.routeWebSocket(/\/api\/events/, () => undefined)
  await page.route(/\/api\/music\/tracks\/.*\/preview/, (route) =>
    route.fulfill({ status: 200, contentType: 'audio/mp4', body: Buffer.alloc(16) }),
  )
  await page.route(/\/api\//, async (route) => {
    const req = route.request()
    const { pathname, searchParams } = new URL(req.url())
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (pathname === `/api/projects/${PROJECT_ID}`) {
      if (req.method() === 'PUT') {
        mock.saves.push((req.postDataJSON() as { project: Project }).project)
        revision++
        return json({ revision })
      }
      return json({ ...project, revision })
    }
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/assets') return json([video])
    if (pathname === '/api/jobs' && req.method() === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>
      mock.jobs.push(body)
      return json({ id: 'job1', kind: 'export', status: 'queued', progress: 0, createdAt: '' })
    }
    if (pathname === '/api/projects' || pathname === '/api/jobs') return json([])
    if (pathname === '/api/trends') return json(trends)
    if (pathname === '/api/trends/sounds/preview-info')
      return json(
        searchParams.get('title') === 'Club Hit'
          ? { available: true, source: 'deezer', duration: 30 }
          : { available: false },
      )
    if (pathname === '/api/trends/sounds/preview') {
      mock.previews.push(searchParams.get('title') ?? '')
      return route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() })
    }
    if (pathname === '/api/trends/sounds/beats')
      return json({
        bpm: 126,
        beats: Array.from({ length: 63 }, (_, i) => Math.round(130_000 + (i * 60_000_000) / 126)),
        downbeats: Array.from({ length: 16 }, (_, i) =>
          Math.round(130_000 + (i * 4 * 60_000_000) / 126),
        ),
        duration: sec(30),
        engine: 'neural',
      })
    if (pathname === '/api/packs')
      return json({
        index: { version: '1', updatedAt: '2026-01-01T00:00:00.000Z', packs: [], fonts: [] },
        manifests: [
          {
            id: 'trend',
            version: '1',
            name: 'Trend',
            curatedAt: '2026-01-01',
            templates: [
              {
                id: 'fast',
                name: 'Fast',
                trendScore: 50,
                slots: [],
                musicHint: { title: 'Espresso (sped up)', bpm: 104 },
              },
            ],
          },
        ],
      })
    if (pathname === '/api/music/suggest') {
      mock.suggestBodies.push(req.postDataJSON() as Record<string, unknown>)
      const result: MusicSuggestResult = {
        tracks: [track('openverse:night', 'Night Drive'), track('openverse:day', 'Day Drive')],
        terms: 'upbeat happy',
        warnings: [],
        tookMs: 12,
      }
      return json(result)
    }
    if (pathname === '/api/music/import') {
      mock.imports.push(req.postDataJSON() as Record<string, unknown>)
      return json({
        asset: musicAsset,
        bpm: 120,
        beats: musicAsset.beats,
        downbeats: [sec(30)],
        section: { start: sec(30), end: sec(38) },
      })
    }
    if (pathname === '/api/music/available')
      return json([track('openverse:night', 'Night Drive'), track('ccmixter:7', 'Sunday Lofi')])
    if (pathname === '/api/music/search') {
      mock.searches.push(Object.fromEntries(searchParams))
      if (searchParams.get('q') === 'Tum Hi Ho')
        return json({ tracks: [], warnings: ['Openverse: rate limited, retry in 850 min'] })
      return json({
        tracks: [
          track('openverse:night', 'Night Drive'),
          track('ccmixter:7', 'Sunday Lofi', {
            licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
          }),
        ],
        warnings: [],
      })
    }
    return json({ error: 'not found' }, 404)
  })
  return mock
}

const openAudioPanel = async (page: Page, tab = 'Songs') => {
  await page.goto(`/p/${PROJECT_ID}`)
  await expect(page.getByTestId('timeline')).toBeVisible()
  await page.getByRole('button', { name: 'Audio', exact: true }).click()
  await expect(page.getByRole('tab', { name: tab })).toBeVisible()
  await page.getByRole('tab', { name: tab }).click()
}

// A service worker that claims the page would serve `/api` itself, bypassing `page.route`.
test.use({ serviceWorkers: 'block' })

const addSong = async (page: Page, name = 'Night Drive') => {
  await page
    .getByTestId('song-list')
    .getByRole('button', { name: `Add ${name}` })
    .click()
}

const musicOf = (mock: Mock) =>
  mock.saves
    .at(-1)
    ?.tracks.flatMap((t) => t.clips)
    .filter((c) => c.type === 'audio' && c.role === 'music') ?? []

test.describe('songs', () => {
  test('one tap adds a song from its chorus, trimmed to the reel', async ({ page }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page)
    await expect(page.getByTestId('music-track')).toHaveCount(2)
    await addSong(page)
    await expect
      .poll(() => mock.imports[0])
      .toEqual({
        trackId: 'openverse:night',
        length: sec(8),
      })
    await expect.poll(() => musicOf(mock).length).toBe(1)
    expect(musicOf(mock)[0]).toMatchObject({
      assetId: 'm1',
      start: 0,
      duration: sec(8),
      in: sec(30),
      role: 'music',
    })
    expect(mock.saves.at(-1)!.markers.filter((m) => m.kind === 'beat')).toHaveLength(5)
    // The row says so; another song takes its place.
    await expect(page.getByRole('button', { name: 'Add again: Night Drive' })).toBeVisible()
    await addSong(page, 'Sunday Lofi')
    await expect.poll(() => mock.imports.length).toBe(2)
    await expect.poll(() => musicOf(mock).length).toBe(1)
  })

  test('kinds and words narrow the list, and a song plays', async ({ page, browserName }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page)
    await expect.poll(() => mock.searches.length).toBe(1)
    expect(mock.searches[0]).toMatchObject({ length: String(sec(8)), limit: '25' })
    await page.getByRole('radio', { name: 'Chill' }).click()
    await expect.poll(() => mock.searches.at(-1)).toMatchObject({ mood: 'chill' })
    await page.getByRole('radio', { name: 'Indian' }).click()
    await expect.poll(() => mock.searches.at(-1)).toMatchObject({ genre: 'indian' })
    await page.getByRole('searchbox', { name: 'Search music' }).fill('love')
    await expect.poll(() => mock.searches.at(-1)).toMatchObject({ genre: 'indian', q: 'love' })
    await expect(page.getByTestId('music-track').first()).toContainText('120 BPM')

    // Playwright's WebKit build does not fetch <audio> sources, so only Chromium asserts the
    // request (the fake 16-byte audio cannot play, so the player resets: the request is the contract).
    const previewRequest =
      browserName === 'webkit'
        ? undefined
        : page.waitForRequest(/\/api\/music\/tracks\/.*\/preview/)
    await page.getByRole('button', { name: 'Preview Sunday Lofi' }).click()
    if (previewRequest) expect((await previewRequest).url()).toContain('ccmixter')
  })

  test('says why a chart song is not there, and leads to a file of one’s own', async ({ page }) => {
    await mockApi(page)
    await openAudioPanel(page)
    await page.getByRole('searchbox', { name: 'Search music' }).fill('Tum Hi Ho')
    const list = page.getByTestId('song-list')
    await expect(list).toContainText('No free song for “Tum Hi Ho”')
    await expect(list).toContainText('Chart songs are not free to download')
    await expect(list).not.toContainText('Openverse')
    // Without a connection the list does not claim that there is no such song.
    await page.context().setOffline(true)
    await page.getByRole('searchbox', { name: 'Search music' }).fill('night')
    await expect(list).toContainText('No connection')
    await expect(list).not.toContainText('No free song')
    await page.context().setOffline(false)
    await expect(list.getByTestId('music-track').first()).toBeVisible()
    await list.getByRole('button', { name: 'My file' }).click()
    await expect(page.getByText('Upload', { exact: true })).toBeVisible()
  })

  test('a new reel gets a song from the same list', async ({ page }) => {
    await mockApi(page)
    const asked: string[] = []
    page.on('request', (r) => {
      if (r.url().includes('/preview')) asked.push(r.url())
    })
    await page.goto('/?autoedit=1')
    await page.getByTestId('autoedit-clips').setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from('x'),
    })
    await page.getByRole('button', { name: /Song & topic/ }).click()
    await page.getByTestId('autoedit-choose-song').click()
    await page.getByTestId('song-list').getByRole('button', { name: 'Choose Night Drive' }).click()
    await expect(page.getByTestId('chosen-recording')).toContainText('Night Drive')
    // The host fetches it while the rest is chosen.
    await expect.poll(() => asked.length).toBe(1)
  })

  test('shows the trending sound hint with a copy button', async ({ page }) => {
    await mockApi(page)
    await openAudioPanel(page, 'Trending')
    const hint = page.getByTestId('trending-hint')
    await expect(hint).toContainText('Espresso (sped up)')
    await expect(hint).toContainText('104 BPM')
    await hint.getByRole('button', { name: 'Copy' }).click()
    expect(await page.evaluate(() => (window as { __copied?: string }).__copied)).toBe(
      'Espresso (sped up)',
    )
  })

  test('the export dialog offers the CC BY credit for the caption', async ({ page }) => {
    await mockApi(page)
    await openAudioPanel(page)
    await addSong(page)
    await expect(page.getByRole('button', { name: 'Add again: Night Drive' })).toBeVisible()
    await page
      .getByRole('button', { name: /^Export$/ })
      .first()
      .click()
    const credits = page.getByTestId('music-credits')
    await expect(credits).toContainText('"Night Drive" by DJ X · CC BY 4.0')
    await credits.getByRole('button', { name: 'Copy credits' }).click()
    expect(await page.evaluate(() => (window as { __copied?: string }).__copied)).toContain(
      'Music: "Night Drive"',
    )
    await page.getByRole('switch', { name: 'Include music' }).click()
    await expect(credits).toHaveCount(0)
  })
})

test.describe('trending sounds', () => {
  test('a free song like it is one tap away, and plays', async ({ page }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page, 'Trending')
    const free = page.getByTestId('trending-sound').first().getByTestId('free-like-it')
    await expect(free).toContainText('Night Drive')
    await expect(free.getByRole('button', { name: 'Preview Night Drive' })).toBeVisible()
    await free.getByRole('button', { name: 'Add Night Drive' }).click()
    await expect.poll(() => mock.imports[0]).toMatchObject({ trackId: 'openverse:night' })
    await expect.poll(() => musicOf(mock).length).toBe(1)
  })

  test('copy the name, insert a similar free track (trend-matched)', async ({ page }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page, 'Trending')
    const row = page.getByTestId('trending-sound').first()
    await expect(row).toContainText('Club Hit')
    await expect(row).toContainText('126 BPM')
    await expect(row).toContainText('New today')
    // A file of one's own: one tap, nothing to open first.
    await expect(row.getByTestId('add-sound-file')).toBeAttached()
    await row.getByRole('button', { name: 'More for Club Hit' }).click()
    await row.getByRole('button', { name: 'Copy name' }).click()
    expect(await page.evaluate(() => (window as { __copied?: string }).__copied)).toBe(
      'Club Hit – DJ Y',
    )
    await row.getByTestId('use-sound').click()
    await row.getByTestId('find-similar').click()
    await expect.poll(() => mock.imports.length).toBe(1)
    expect(mock.suggestBodies.at(-1)).toMatchObject({
      order: 'trend',
      sound: { title: 'Club Hit', artist: 'DJ Y', bpm: 126, mood: 'energetic' },
    })
    await expect
      .poll(() =>
        mock.saves
          .at(-1)
          ?.tracks.flatMap((t) => t.clips)
          .some((c) => c.type === 'audio' && c.role === 'music'),
      )
      .toBe(true)
    await page.getByTestId('export-open').click()
    await expect(page.getByTestId('export-music-hint')).toContainText('The song in this reel')
  })

  test('preview and match cuts without muting timeline music', async ({ page }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page, 'Trending')
    test.skip(
      !(await page.evaluate(() => typeof AudioContext !== 'undefined')),
      'in-editor preview requires Web Audio',
    )
    // iPhones open the audio output only within the tap; the song arrives after it.
    await page.evaluate(() => {
      const g = globalThis as typeof globalThis & { rfOpened?: (string | undefined)[] }
      const opened: (string | undefined)[] = (g.rfOpened = [])
      const Real = AudioContext
      g.AudioContext = class extends Real {
        constructor(o?: AudioContextOptions) {
          super(o)
          opened.push(window.event?.type)
        }
      }
    })
    const row = page.getByTestId('trending-sound').first()
    await row.getByTestId('preview-sound').click()
    await expect(row.getByTestId('sound-previewing')).toBeVisible()
    expect(
      await page.evaluate(() => (globalThis as { rfOpened?: (string | undefined)[] }).rfOpened),
    ).toEqual(['click'])
    expect(mock.previews).toEqual(['Club Hit'])
    // The preview never becomes an asset or a clip.
    expect(mock.imports).toHaveLength(0)

    const saves = mock.saves.length
    await row.getByTestId('match-cuts').click()
    await expect.poll(() => mock.saves.length).toBeGreaterThan(saves)

    await page
      .getByRole('button', { name: /^Export$/ })
      .first()
      .click()
    await expect(page.getByTestId('export-music-hint')).toContainText('The song in this reel')
    await page.getByTestId('export-start').click()
    await expect.poll(() => mock.jobs.length).toBe(1)
    expect(mock.jobs[0]).toMatchObject({ kind: 'export', payload: { settings: { music: 'keep' } } })
  })

  test('a sound without an official preview offers the closest free match', async ({ page }) => {
    const mock = await mockApi(page)
    await openAudioPanel(page, 'Trending')
    test.skip(
      !(await page.evaluate(() => typeof AudioContext !== 'undefined')),
      'in-editor preview requires Web Audio',
    )
    const row = page.getByTestId('trending-sound').nth(1)
    await row.getByTestId('preview-sound').click()
    await expect(row.getByTestId('no-preview')).toBeVisible()
    await row.getByRole('button', { name: 'Use the closest free match' }).click()
    await expect.poll(() => mock.imports.length).toBe(1)
    expect(mock.previews).toHaveLength(0)
  })

  test('a browser without Web Audio offers the provider link instead of in-editor preview', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(globalThis, 'AudioContext', { value: undefined }),
    )
    const mock = await mockApi(page)
    await openAudioPanel(page, 'Trending')
    const row = page.getByTestId('trending-sound').first()
    await expect(row.getByTestId('preview-sound')).toHaveCount(0)
    await expect(row.getByTestId('listen-sound')).toHaveAttribute('href', trends.sounds[0]!.link)
    expect(mock.previews).toHaveLength(0)
  })

  test('with previews off (host default): listen on Deezer, explicit Instagram cuts export without music', async ({
    page,
  }) => {
    const mock = await mockApi(page)
    await page.route('**/api/trends', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...trends, soundPreview: false }),
      }),
    )
    await openAudioPanel(page, 'Trending')
    const row = page.getByTestId('trending-sound').first()
    await expect(row.getByTestId('preview-sound')).toHaveCount(0)
    await expect(row.getByTestId('listen-sound')).toHaveAttribute('href', trends.sounds[0]!.link)
    const saves = mock.saves.length
    await row.getByRole('button', { name: 'More for Club Hit' }).click()
    await row.getByTestId('match-cuts').click()
    await expect.poll(() => mock.saves.length).toBeGreaterThan(saves)
    expect(mock.previews).toHaveLength(0)
    await row.getByTestId('use-sound').click()
    await page
      .getByRole('button', { name: /^Export$/ })
      .first()
      .click()
    await expect(page.getByTestId('export-music-hint')).toContainText('Add the sound in Instagram')
  })
})
