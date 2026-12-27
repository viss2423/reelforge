/**
 * The pro features in real browsers with a mocked API: the export share step (post kit),
 * the cover picker, Auto zoom, transcript cutting, the "Ask to edit" bar, caption
 * translation and shorts from a long video. Host jobs finish at once with canned results;
 * every edit is read back from the autosave PUT bodies.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './throttle.ts'
import { Asset, Project, sec, type MediaClip, type Word } from '@reelforge/core'
import { openTool, openAiTools, openAiChat } from './dock.ts'

const PROJECT_ID = 'pro-e2e'
const NOW = '2026-01-01T00:00:00.000Z'

const video = (id: string, duration = sec(10), extra: Partial<Asset> = {}) =>
  Asset.parse({
    id,
    kind: 'video',
    name: `${id}.mp4`,
    size: 1000,
    mime: 'video/mp4',
    createdAt: NOW,
    duration,
    width: 1080,
    height: 1920,
    hasVideo: true,
    hasAudio: true,
    proxy: 'ready',
    thumbnails: 'ready',
    waveform: 'ready',
    ...extra,
  })

const w = (text: string, start: number, end: number, extra: Partial<Word> = {}): Word => ({
  text,
  start,
  end,
  confidence: 1,
  filler: false,
  emphasis: false,
  ...extra,
})

const WORDS: Word[] = [
  w('This', 0, sec(0.3)),
  w('um', sec(0.5), sec(0.8), { filler: true }),
  w('is', sec(1), sec(1.2)),
  w('HUGE', sec(1.3), sec(1.8), { emphasis: true }),
  w('news.', sec(1.9), sec(2.3)),
  w('Here', sec(4), sec(4.3)),
  w('is', sec(4.4), sec(4.6)),
  w('why.', sec(4.7), sec(5.1), { emphasis: true }),
]

const baseProject = (captions = true, assetId = 'v1', length = sec(6)) =>
  Project.parse({
    id: PROJECT_ID,
    name: 'Pro e2e',
    createdAt: NOW,
    updatedAt: NOW,
    revision: 1,
    tracks: [
      {
        id: 'main',
        kind: 'main',
        clips: [{ id: 'c0', type: 'video', assetId, start: 0, duration: length, in: 0 }],
      },
      { id: 'text', kind: 'text', clips: [] },
      { id: 'audio', kind: 'audio', clips: [] },
    ],
    ...(captions
      ? {
          captions: {
            enabled: true,
            language: 'en',
            words: WORDS,
            style: { base: {} },
          },
        }
      : {}),
  })

interface Mock {
  saves: Project[]
  jobs: Array<{ kind: string; payload: unknown }>
  created: Project[]
}

const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
)

const mockApi = async (
  page: Page,
  opts: { project: Project; assets: Asset[]; llm?: boolean; results?: Record<string, unknown> },
): Promise<Mock> => {
  const mock: Mock = { saves: [], jobs: [], created: [] }
  let project = opts.project
  let revision = project.revision
  let seq = 0
  const jobs: unknown[] = []
  await page.addInitScript(() => {
    localStorage.setItem('rf.token', 'e2e-token')
    localStorage.setItem('rf.deviceId', 'e2e-device')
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
  await page.route(/\/api\//, async (route) => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/system')
      return json({
        version: 'e2e',
        toolchain: { llm: { installed: !!opts.llm, model: opts.llm ? 'Qwen3.5-4B.gguf' : null } },
      })
    if (pathname === '/api/packs')
      return json({ index: { version: '1', updatedAt: NOW, packs: [], fonts: [] }, manifests: [] })
    if (pathname === '/api/trends')
      return json({
        sounds: [
          {
            title: 'Espresso',
            artist: 'Sabrina Carpenter',
            bpm: 104,
            measured: true,
            sources: [],
            link: '',
          },
        ],
        hashtags: ['reels', 'fyp'],
        topics: [],
        formats: [],
        aesthetics: [],
        items: [],
      })
    if (pathname.startsWith('/api/music')) return json({ error: 'not found' }, 404)
    if (pathname === `/api/projects/${PROJECT_ID}/cover.jpg`)
      return route.fulfill({ status: 200, contentType: 'image/jpeg', body: JPEG })
    if (pathname === '/api/projects' && req.method() === 'POST') {
      const body = req.postDataJSON() as { name: string }
      const p = Project.parse({
        ...baseProject(false),
        id: `short${mock.created.length + 1}`,
        name: body.name,
      })
      mock.created.push(p)
      return json(p)
    }
    if (pathname === '/api/projects') return json([])
    const own = /^\/api\/projects\/([^/]+)$/.exec(pathname)
    if (own) {
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as { project: Project }
        if (own[1] === PROJECT_ID) {
          mock.saves.push(body.project)
          project = body.project
        } else mock.created.push(body.project)
        return json({ revision: ++revision })
      }
      if (own[1] === PROJECT_ID) return json({ ...project, revision })
      const other = mock.created.findLast((p) => p.id === own[1])
      return other ? json({ ...other, revision: 2 }) : json({ error: 'not found' }, 404)
    }
    if (pathname === '/api/assets') return json(opts.assets)
    const asset = /^\/api\/assets\/([^/]+)$/.exec(pathname)
    if (asset) return json(opts.assets.find((a) => a.id === asset[1]) ?? {})
    if (pathname === '/api/jobs' && req.method() === 'POST') {
      const body = req.postDataJSON() as { kind: string; payload: unknown }
      mock.jobs.push({ kind: body.kind, payload: body.payload })
      const results: Record<string, unknown> = {
        export: { file: 'x.mp4' },
        cover: { version: 7 },
        copywriter: {
          hooks: ['Wait for it'],
          caption: 'This changes everything',
          hashtags: ['#news', '#fyp'],
        },
        transcribe: { words: WORDS },
        scenes: { scenes: [] },
        emphasis: { marks: [{ index: 3 }], chapters: [] },
        ...opts.results,
      }
      let result = results[body.kind]
      if (body.kind === 'translate')
        result = {
          lines: (body.payload as { phrases: string[] }).phrases.map((p) => `ES ${p}`),
        }
      const job = {
        id: `j${++seq}`,
        kind: body.kind,
        status: 'done',
        progress: 1,
        createdAt: NOW,
        projectId: PROJECT_ID,
        result,
      }
      jobs.push(job)
      return json(job)
    }
    if (pathname === '/api/jobs') return json(jobs)
    if (/^\/api\/jobs\/[^/]+$/.test(pathname))
      return json(jobs.find((j) => (j as { id: string }).id === pathname.split('/').at(-1)))
    return json({ error: 'not found' }, 404)
  })
  return mock
}

const last = (m: Mock) => m.saves.at(-1)
const mainOf = (p: Project | undefined) =>
  (p?.tracks.find((t) => t.kind === 'main')?.clips ?? []) as MediaClip[]
const kinds = (m: Mock) => m.jobs.map((j) => j.kind)

/** Opens the AI panel and a tool tile (expanding "More tools" when needed). */
const aiTool = async (page: Page, label: string) => {
  await openAiTools(page)
  const tile = page.getByRole('button', { name: label, exact: true })
  if (!(await tile.isVisible())) {
    const more = page.getByRole('button', { name: 'More tools' })
    if (await more.isVisible()) await more.click()
  }
  await tile.click()
}

test.use({ serviceWorkers: 'block' })

test.describe('pro features', () => {
  test('export → share step: video, download, caption + hashtags, trending sound, cover', async ({
    page,
  }) => {
    const mock = await mockApi(page, { project: baseProject(), assets: [video('v1')], llm: true })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    const done = page.getByTestId('export-done')
    await expect(done).toBeVisible()
    await expect(page.getByTestId('export-download')).toHaveAttribute(
      'href',
      /\/api\/exports\/j\d+\/file\?download=1/,
    )
    const kit = page.getByTestId('share-kit')
    await expect(kit.getByTestId('share-sound')).toContainText('Espresso — Sabrina Carpenter')
    await kit.getByTestId('share-write-caption').click()
    await expect.poll(() => kinds(mock)).toContain('copywriter')
    await kit.getByTestId('share-copy-caption').click()
    expect(await page.evaluate(() => (window as { __copied?: string }).__copied)).toBe(
      // The one that fits the text in the reel, and not the other.
      'This changes everything\n\n#news',
    )
    await expect(kit.getByTestId('share-choose-cover')).toBeVisible()
    await page.getByTestId('export-back-to-edit').click()
    await expect(done).toBeHidden()
  })

  test('one copy combines the caption with the rendered music credit once', async ({ page }) => {
    const credit = 'Night Drive by DJ X (CC BY 4.0)'
    await mockApi(page, {
      project: baseProject(),
      assets: [video('v1')],
      llm: true,
      results: { export: { file: 'reel.mp4', musicCredits: [credit, credit] } },
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await expect(page.getByTestId('music-credits')).toContainText(credit)
    await expect(page.getByTestId('share-sound')).toHaveCount(0)
    await page.getByTestId('share-write-caption').click()
    await page.getByTestId('share-copy-caption').click()
    expect(await page.evaluate(() => Reflect.get(window, '__copied'))).toBe(
      `This changes everything\n\nMusic: ${credit} — mixed for this reel.\n\n#news`,
    )
  })

  test('cover picker: frame + title, saved in the project, rendered and offered on share', async ({
    page,
  }) => {
    const mock = await mockApi(page, { project: baseProject(), assets: [video('v1')] })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await openTool(page, 'cover')
    await expect(page.getByTestId('cover-picker')).toBeVisible()
    await page.getByTestId('cover-title').fill('Big news')
    await page.getByRole('radio', { name: 'Box' }).click()
    await page.getByRole('radio', { name: 'Top' }).click()
    await page.getByTestId('cover-save').click()
    await expect
      .poll(() => last(mock)?.cover)
      .toMatchObject({ title: 'Big news', style: 'box', position: 'top' })
    await expect.poll(() => kinds(mock)).toContain('cover')
    await expect(page.getByTestId('cover-image')).toBeVisible()
    // The preview override is gone with the panel; the share step offers the rendered cover.
    await page.keyboard.press('Escape')
    await page.getByTestId('export-open').click()
    await page.getByTestId('export-start').click()
    await expect(page.getByTestId('share-cover-download')).toHaveAttribute(
      'href',
      /cover\.jpg\?download=1/,
    )
  })

  test('auto zoom: one tap adds punch-ins on the key words, Remove takes them away', async ({
    page,
  }) => {
    const mock = await mockApi(page, { project: baseProject(), assets: [video('v1')] })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await aiTool(page, 'Auto zoom')
    await page.getByRole('radio', { name: 'Strong' }).click()
    await page.getByTestId('zoom-apply').click()
    await expect.poll(() => mainOf(last(mock))[0]?.autoZoom).toEqual({ intensity: 0.85 })
    const keys = mainOf(last(mock))[0]!.transform.scale.keyframes
    // Two emphasised words → two punch-ins (in, peak, hold, out each).
    expect(keys).toHaveLength(8)
    expect(Math.max(...keys.map((k) => k.value))).toBeCloseTo(1.176)
    await page.getByTestId('zoom-remove').click()
    await expect.poll(() => mainOf(last(mock))[0]?.transform.scale.keyframes.length).toBe(0)
  })

  test('transcript: select words and delete them; remove all fillers', async ({ page }) => {
    const mock = await mockApi(page, { project: baseProject(), assets: [video('v1')] })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await openTool(page, 'transcript')
    const words = page.getByTestId('transcript-word')
    await expect(words).toHaveCount(8)
    await expect(words.nth(1)).toHaveAttribute('data-filler', '')
    await expect(page.getByTestId('transcript-pause')).toHaveCount(1) // 2.3 s → 4.0 s
    await page.getByTestId('transcript-remove-fillers').click()
    await expect.poll(() => last(mock)?.captions?.words.map((x) => x.text)).not.toContain('um')
    const afterFillers = mainOf(last(mock)).reduce((n, c) => n + c.duration, 0)
    expect(afterFillers).toBeLessThan(sec(6))
    // "is HUGE" → cut up to the next word.
    await words.nth(1).click()
    await words.nth(2).click()
    await expect(page.getByTestId('transcript-selection')).toContainText('2 words')
    await page.getByTestId('transcript-delete').click()
    await expect
      .poll(() => last(mock)?.captions?.words.map((x) => x.text))
      .toEqual(['This', 'news.', 'Here', 'is', 'why.'])
    const total = mainOf(last(mock)).reduce((n, c) => n + c.duration, 0)
    expect(total).toBeLessThan(afterFillers - sec(0.8))
  })

  test('the chat runs the plan of the local model, as one undo step', async ({ page }) => {
    const mock = await mockApi(page, {
      project: baseProject(),
      assets: [video('v1')],
      llm: true,
      results: {
        assistant: {
          think: 'German captions, warmer.',
          steps: [
            { do: 'translate', text: 'de' },
            { do: 'adjust', text: 'warmth', value: 25 },
          ],
          reply: '',
          cannot: '',
          ranker: 'llm',
        },
      },
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await openAiChat(page)
    await page.getByTestId('chat-input').fill('Untertitel auf Deutsch bitte und etwas wärmer')
    await page.getByTestId('chat-send').click()
    await expect.poll(() => last(mock)?.captions?.language).toBe('de')
    expect(kinds(mock)).toEqual(expect.arrayContaining(['assistant', 'translate']))
    expect(mainOf(last(mock))[0]!.adjustments.temperature).toBeGreaterThan(0)
    await page.getByTestId('chat-reply').last().getByTestId('chat-undo').click()
    await expect.poll(() => last(mock)?.captions?.language).not.toBe('de')
    expect(mainOf(last(mock))[0]!.adjustments.temperature).toBe(0)
  })

  test('translate captions keeps timing and the original as another language', async ({ page }) => {
    const mock = await mockApi(page, { project: baseProject(), assets: [video('v1')], llm: true })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await aiTool(page, 'Translate')
    await page.getByRole('radio', { name: 'Spanish' }).click()
    await page.getByTestId('translate-apply').click()
    await expect.poll(() => last(mock)?.captions?.language).toBe('es')
    const p = last(mock)!
    expect(p.captions!.words[0]).toMatchObject({ text: 'ES', start: 0 })
    expect(p.captions!.words.at(-1)!.end).toBe(sec(5.1))
    expect(p.captionTracks?.map((t) => t.language)).toEqual(['en'])
    await expect(page.getByTestId('caption-languages')).toContainText('English')
  })

  test('shorts: proposals from a long video open as separate projects', async ({ page }) => {
    const long = video('long', sec(600), { transcript: WORDS, scenes: [] })
    const mock = await mockApi(page, {
      project: baseProject(true, 'long', sec(600)),
      assets: [long],
      results: {
        shorts: {
          shorts: [
            {
              start: sec(60),
              end: sec(90),
              title: 'Why it matters',
              score: 91,
              reason: 'Question hook',
              hook: 'Why?',
            },
            {
              start: sec(200),
              end: sec(228),
              title: 'The big reveal',
              score: 78,
              reason: 'Payoff',
              hook: 'So',
            },
          ],
        },
      },
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await aiTool(page, 'Shorts')
    await page.getByTestId('shorts-find').click()
    const cards = page.getByTestId('short-card')
    await expect(cards).toHaveCount(2)
    await expect(cards.first()).toContainText('Why it matters')
    await expect(cards.first()).toContainText('91')
    expect(mock.jobs.find((j) => j.kind === 'shorts')?.payload).toEqual({
      assetId: 'long',
      target: sec(30),
      count: 4,
    })
    await cards.first().getByTestId('short-open').click()
    await expect(page).toHaveURL(/\/p\/short1$/)
    const saved = mock.created.findLast((p) => p.id === 'short1' && mainOf(p)[0]?.in === sec(60))
    expect(saved).toBeDefined()
    expect(mainOf(saved)[0]!.duration).toBe(sec(30))
  })
})
