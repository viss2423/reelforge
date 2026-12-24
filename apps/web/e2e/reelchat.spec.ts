/**
 * Reel chat and media reuse in real browsers with a mocked API:
 *  - chat: "make it more cinematic" → visible changes in the reply + the saved project →
 *    Undo for that turn → the conversation survives a reload (stored on the "host");
 *  - Auto edit's result offers "Change something?" (opens the chat);
 *  - Home "From library" and Auto edit "From your library" start a reel from library media
 *    without a single upload request;
 *  - a project card's "Make another reel from these".
 */
import { expect, test, type Page } from '@playwright/test'
import { Asset, Project, sec, textSpans, type ChatMessage } from '@reelforge/core'
import { addFirstClips, autoEditClips, openAiChat, openTool } from './dock.ts'

const PROJECT_ID = 'chat-e2e'
const NEW_ID = 'chat-new'
const NOW = '2026-01-01T00:00:00.000Z'

const video = (id: string, name = `${id}.mp4`) =>
  Asset.parse({
    id,
    kind: 'video',
    name,
    size: 1000,
    mime: 'video/mp4',
    createdAt: NOW,
    duration: sec(12),
    width: 1920,
    height: 1080,
    hasVideo: true,
    hasAudio: false,
    proxy: 'ready',
    thumbnails: 'ready',
    waveform: 'not-needed',
  })

const project = (id: string, ids: string[]) =>
  Project.parse({
    id,
    name: 'Chat e2e',
    createdAt: NOW,
    updatedAt: NOW,
    revision: 1,
    tracks: [
      {
        id: 'main',
        kind: 'main',
        clips: ids.map((a, i) => ({
          id: `m${i}`,
          type: 'video',
          assetId: a,
          start: sec(i * 4),
          duration: sec(4),
        })),
      },
      { id: 'text', kind: 'text', clips: [] },
      { id: 'audio', kind: 'audio', clips: [] },
    ],
  })

const highlights = {
  ranker: 'heuristic',
  variants: [
    {
      id: 'story',
      label: 'Story',
      moments: [
        { assetId: 'a2', start: sec(2), end: sec(4), role: 'hook', reason: 'x' },
        { assetId: 'a1', start: 0, end: sec(3), role: 'value', reason: 'x' },
      ],
    },
    {
      id: 'chrono',
      label: 'In order',
      moments: [{ assetId: 'a1', start: 0, end: sec(3), role: 'hook', reason: 'x' }],
    },
  ],
}

interface Mock {
  saves: Map<string, Project[]>
  chat: ChatMessage[]
  uploads: string[]
  jobKinds: string[]
  remakes: number
}

const mockApi = async (
  page: Page,
  opts: { projects?: Record<string, Project>; assets: Asset[] },
): Promise<Mock> => {
  const mock: Mock = { saves: new Map(), chat: [], uploads: [], jobKinds: [], remakes: 0 }
  const projects: Record<string, Project> = { ...opts.projects }
  const revisions = new Map<string, number>()
  let jobSeq = 0
  await page.addInitScript(() => {
    localStorage.setItem('rf.token', 'e2e-token')
    localStorage.setItem('rf.deviceId', 'e2e-device')
  })
  await page.routeWebSocket(/\/api\/events/, () => undefined)
  await page.route(/\/api\//, async (route) => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (pathname.startsWith('/api/uploads')) {
      mock.uploads.push(`${req.method()} ${pathname}`)
      return json({ error: 'no uploads expected' }, 500)
    }
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/system')
      return json({ version: 'e2e', toolchain: { llm: { installed: false, model: null } } })
    if (pathname === '/api/packs')
      return json({ index: { version: '1', updatedAt: NOW, packs: [], fonts: [] }, manifests: [] })
    if (pathname === '/api/trends' || pathname.startsWith('/api/music'))
      return json({ error: 'not found' }, 404)
    if (pathname === '/api/assets') return json(opts.assets)
    if (pathname === '/api/assets/usage')
      return json({ a1: [{ id: PROJECT_ID, name: 'Chat e2e' }] })
    const asset = /^\/api\/assets\/([^/]+)$/.exec(pathname)
    if (asset) return json(opts.assets.find((a) => a.id === asset[1]) ?? {})
    if (pathname === '/api/projects' && req.method() === 'POST') {
      const body = req.postDataJSON() as { name: string }
      projects[NEW_ID] = { ...project(NEW_ID, []), name: body.name }
      return json(projects[NEW_ID], 201)
    }
    if (pathname === '/api/projects')
      return json(
        Object.values(projects).map((p) => ({
          id: p.id,
          name: p.name,
          createdAt: NOW,
          updatedAt: NOW,
          duration: sec(8),
          thumbAssetId: 'a1',
        })),
      )
    const remake = /^\/api\/projects\/([^/]+)\/remake$/.exec(pathname)
    if (remake) {
      mock.remakes++
      const src = projects[remake[1]!]!
      const ids = [
        ...new Set(
          src.tracks[0]!.clips.map((c) => ('assetId' in c ? c.assetId : '')).filter(Boolean),
        ),
      ] as string[]
      projects[NEW_ID] = { ...project(NEW_ID, ids), name: `${src.name} (2)` }
      return json(projects[NEW_ID], 201)
    }
    const chat = /^\/api\/projects\/([^/]+)\/chat(?:\/([^/]+))?$/.exec(pathname)
    if (chat) {
      if (req.method() === 'GET') return json({ messages: mock.chat })
      if (req.method() === 'POST') {
        const { messages } = req.postDataJSON() as { messages: ChatMessage[] }
        for (const m of messages) {
          const i = mock.chat.findIndex((x) => x.id === m.id)
          if (i >= 0) mock.chat[i] = m
          else mock.chat.push(m)
        }
        return json({ messages }, 201)
      }
      if (req.method() === 'PATCH') {
        const m = mock.chat.find((x) => x.id === chat[2])!
        Object.assign(m, req.postDataJSON())
        return json(m)
      }
    }
    const one = /^\/api\/projects\/([^/]+)$/.exec(pathname)
    if (one && projects[one[1]!]) {
      const id = one[1]!
      if (req.method() === 'PUT') {
        const saved = (req.postDataJSON() as { project: Project }).project
        projects[id] = saved
        mock.saves.set(id, [...(mock.saves.get(id) ?? []), saved])
        const revision = (revisions.get(id) ?? 1) + 1
        revisions.set(id, revision)
        return json({ revision })
      }
      return json({ ...projects[id], revision: revisions.get(id) ?? 1 })
    }
    if (pathname === '/api/jobs' && req.method() === 'POST') {
      const body = req.postDataJSON() as { kind: string }
      mock.jobKinds.push(body.kind)
      const result: Record<string, unknown> = { scenes: { scenes: [sec(3)] }, highlights }
      return json({
        id: `j${++jobSeq}`,
        kind: body.kind,
        status: 'done',
        progress: 1,
        createdAt: NOW,
        result: result[body.kind],
      })
    }
    if (pathname === '/api/jobs') return json([])
    return json({ error: 'not found' }, 404)
  })
  return mock
}

const lastSave = (m: Mock, id = PROJECT_ID) => m.saves.get(id)?.at(-1)
const mainOf = (p: Project | undefined) => p?.tracks.find((t) => t.kind === 'main')?.clips ?? []

test.use({ serviceWorkers: 'block' })

test.describe('Reel chat', () => {
  test('"make it more cinematic" → visible changes → Undo → history survives a reload', async ({
    page,
  }) => {
    const mock = await mockApi(page, {
      projects: { [PROJECT_ID]: project(PROJECT_ID, ['a1', 'a2', 'a3']) },
      assets: [video('a1'), video('a2'), video('a3')],
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('editor')).toBeVisible()
    await openAiChat(page)

    await page.getByTestId('chat-input').fill('make it more cinematic')
    await page.getByTestId('chat-send').click()
    const reply = page.getByTestId('chat-reply').last()
    await expect(reply).toContainText(/more cinematic/i)
    const changes = reply.getByTestId('chat-changes')
    await expect(changes).toContainText('Cinematic bars (1.9:1)')
    await expect(changes).toContainText('Soft dissolves between shots')
    await expect(changes).toContainText(/Colour: more contrast/)
    // The edit reached the project (autosave), so the preview shows it too.
    await expect.poll(() => lastSave(mock)?.settings.letterbox, { timeout: 20_000 }).toBe(1.9)
    expect(
      mainOf(lastSave(mock))
        .slice(1)
        .every((c) => 'transitionIn' in c && c.transitionIn),
    ).toBe(true)

    await reply.getByTestId('chat-undo').click()
    await expect(reply.getByTestId('chat-undone')).toBeVisible()
    await expect
      .poll(() => lastSave(mock)?.settings.letterbox ?? 'none', { timeout: 20_000 })
      .toBe('none')
    expect(mainOf(lastSave(mock)).some((c) => 'transitionIn' in c && c.transitionIn)).toBe(false)
    await expect.poll(() => mock.chat.find((m) => m.role === 'assistant')?.undone).toBe(true)

    await page.reload()
    await expect(page.getByTestId('editor')).toBeVisible()
    await openAiChat(page)
    await expect(page.getByTestId('chat-user')).toHaveText('make it more cinematic')
    await expect(page.getByTestId('chat-reply').getByTestId('chat-undone')).toBeVisible()
  })

  test('"undo that" and suggestion chips work in the conversation', async ({ page }) => {
    const mock = await mockApi(page, {
      projects: { [PROJECT_ID]: project(PROJECT_ID, ['a1', 'a2']) },
      assets: [video('a1'), video('a2')],
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await openAiChat(page)
    await page.getByTestId('chat-input').fill('brighter')
    await page.getByTestId('chat-send').click()
    await expect(page.getByTestId('chat-reply').last()).toContainText(/brighter/i)
    await expect
      .poll(
        () =>
          mainOf(lastSave(mock))[0]?.type === 'video' &&
          (mainOf(lastSave(mock))[0] as { adjustments: { brightness: number } }).adjustments
            .brightness,
        { timeout: 20_000 },
      )
      .toBe(12)
    await page.getByTestId('chat-input').fill('undo that')
    await page.getByTestId('chat-input').press('Enter')
    await expect(page.getByTestId('chat-reply').last()).toContainText(/Undid/)
    await expect
      .poll(
        () =>
          (mainOf(lastSave(mock))[0] as { adjustments: { brightness: number } }).adjustments
            .brightness,
        { timeout: 20_000 },
      )
      .toBe(0)
  })

  test('Auto edit result → "Change something?" opens the chat', async ({ page }) => {
    const mock = await mockApi(page, {
      projects: { [PROJECT_ID]: project(PROJECT_ID, ['a1', 'a2']) },
      assets: [
        video('a1'),
        Asset.parse({
          ...video('a2'),
          hasAudio: true,
          transcript: ['Winter', 'in', 'Goa'].map((text, index) => ({
            text,
            start: sec(2.1 + index * 0.2),
            end: sec(2.25 + index * 0.2),
            confidence: 1,
          })),
        }),
      ],
    })
    await page.goto(`/p/${PROJECT_ID}`)
    // This test edits a generated title. Natural deliberately has no automatic title.
    await autoEditClips(page, 'Energetic')
    const bar = page.getByTestId('autoedit-result')
    await expect(bar).toBeVisible({ timeout: 30_000 })
    // The chat is open already; closed, the bar leads back to it on a wide window. A phone
    // has no such bar: its AI tool does.
    await expect(bar.getByTestId('autoedit-chat')).toHaveCount(0)
    await page.getByRole('button', { name: /^(Close chat|Back to properties)$/ }).click()
    await expect(page.getByTestId('reel-chat')).toBeHidden()
    if (page.viewportSize()!.width >= 768) await bar.getByTestId('autoedit-chat').click()
    else await openTool(page, 'ai')
    await expect(page.getByTestId('reel-chat')).toBeVisible()

    const opening = () => {
      const saved = lastSave(mock)
      return saved
        ? textSpans(saved)
            .filter(({ start }) => start < sec(1))
            .map(({ clip }) => clip)
        : []
    }
    const ask = async (request: string) => {
      await page.getByTestId('chat-input').fill(request)
      await page.getByTestId('chat-send').click()
    }
    await expect.poll(() => opening()[0]?.text).toMatch(/winter\s+in\s+goa/i)
    await ask('add a title saying Goa diaries')
    await expect.poll(() => opening().map(({ text }) => text)).toHaveLength(2)
    const own = opening().find(({ text }) => text !== 'Goa diaries')!
    const title = opening().find(({ text }) => text === 'Goa diaries')!
    // Both stay, at heights of their own.
    expect(own.text).toMatch(/winter\s+in\s+goa/i)
    expect(Math.abs(own.transform.y.value - title.transform.y.value)).toBeGreaterThanOrEqual(300)
    const words = () => Object.fromEntries(opening().map(({ id, text }) => [id, text]))

    await ask('change the text to Day 1 in Goa')
    await expect.poll(words).toEqual({ [own.id]: own.text, [title.id]: 'Day 1 in Goa' })

    await page.getByTestId('chat-reply').last().getByTestId('chat-undo').click()
    await expect.poll(words).toEqual({ [own.id]: own.text, [title.id]: 'Goa diaries' })
  })
})

test.describe('AI mode', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  const open = async (page: Page, ids: string[]) => {
    const mock = await mockApi(page, {
      projects: { [PROJECT_ID]: project(PROJECT_ID, ids) },
      assets: ids.map((id) => video(id)),
    })
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('reel-chat')).toBeVisible()
    return mock
  }
  const total = (mock: Mock) =>
    mainOf(lastSave(mock)).reduce((n, c) => n + c.duration, 0) / 1_000_000

  test('is what opens first: preview, shots and chat, with Pro one tap away and remembered', async ({
    page,
  }) => {
    await open(page, ['a1', 'a2'])
    await expect(page.getByTestId('shot-strip').getByRole('button')).toHaveCount(2)
    await expect(page.getByTestId('timeline')).toHaveCount(0)
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveCount(0)
    await page.getByRole('radio', { name: 'Pro' }).click()
    await expect(page.getByTestId('timeline')).toBeVisible()
    await page.reload()
    await expect(page.getByTestId('timeline')).toBeVisible()
    await page.getByRole('radio', { name: 'AI' }).click()
    await expect(page.getByTestId('timeline')).toHaveCount(0)
    await expect(page.getByTestId('reel-chat')).toBeVisible()
  })

  test('Length: one tap for 5 s, any length typed in, and exactly that long', async ({ page }) => {
    const mock = await open(page, ['a1', 'a2'])
    await page.getByTestId('chat-tool-length').click()
    const tray = page.getByTestId('chat-tray')
    await tray.getByRole('radio', { name: '5 s', exact: true }).click()
    await tray.getByTestId('length-apply').click()
    await expect(tray).toHaveCount(0)
    await expect.poll(() => total(mock), { timeout: 20_000 }).toBeCloseTo(5, 2)

    await page.getByTestId('chat-tool-length').click()
    await tray.getByRole('radio', { name: 'Custom' }).click()
    await tray.getByTestId('length-custom').fill('0')
    await expect(tray.getByRole('alert')).toContainText('1 to 180 seconds')
    await tray.getByTestId('length-custom').fill('3.5')
    await tray.getByTestId('length-apply').click()
    await expect.poll(() => total(mock), { timeout: 20_000 }).toBeCloseTo(3.5, 2)

    await page.getByTestId('chat-reply').last().getByTestId('chat-undo').click()
    await expect.poll(() => total(mock), { timeout: 20_000 }).toBeCloseTo(5, 2)
  })

  test('a picked shot is what the next message is about', async ({ page }) => {
    const mock = await open(page, ['a1', 'a2'])
    const second = page.getByTestId('shot-strip').getByRole('button').nth(1)
    await second.click()
    await expect(second).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('chat-input')).toHaveAttribute(
      'placeholder',
      'What about this clip?',
    )
    await page.getByTestId('chat-input').fill('mute this clip')
    await page.getByTestId('chat-input').press('Enter')
    await expect
      .poll(() => mainOf(lastSave(mock)).map((c) => 'audio' in c && c.audio.muted), {
        timeout: 20_000,
      })
      .toEqual([false, true])
    await second.click()
    await expect(second).toHaveAttribute('aria-pressed', 'false')
  })

  test('Auto edit, then every shortcut opens its tool and leads back to the chat', async ({
    page,
  }) => {
    const mock = await open(page, ['a1', 'a2'])
    await page.getByRole('button', { name: 'Edit my reel' }).click()
    await expect.poll(() => mock.jobKinds, { timeout: 30_000 }).toContain('highlights')
    await expect.poll(() => mainOf(lastSave(mock)).length, { timeout: 30_000 }).toBeGreaterThan(0)
    for (const tool of ['music', 'tools']) {
      await page.getByTestId(`chat-tool-${tool}`).click()
      await expect(page.getByTestId('reel-chat')).toBeHidden()
      await page.getByRole('button', { name: /^(Back to chat|Close panel)$/ }).click()
      await expect(page.getByTestId('reel-chat')).toBeVisible()
    }
    await page.getByTestId('chat-add').click()
    await expect(page.getByRole('region', { name: 'Media' })).toBeVisible()
  })

  test('an empty reel asks for clips first', async ({ page }) => {
    await open(page, [])
    await addFirstClips(page)
    await expect(page.getByRole('region', { name: 'Media' })).toBeVisible()
    await expect(page.getByTestId('chat-tool-length')).toBeDisabled()
  })
})

test.describe('Reuse media across reels', () => {
  test('Home → From library → a new reel in pick order, with no upload requests', async ({
    page,
  }) => {
    const mock = await mockApi(page, {
      assets: [video('a1', 'beach.mp4'), video('a2', 'city.mp4'), video('a3', 'food.mp4')],
    })
    await page.goto('/')
    await page.getByTestId('home-library').click()
    const picker = page.getByTestId('library-picker')
    await expect(picker).toBeVisible()
    await picker.getByTestId('library-search').fill('i')
    await expect(picker.getByTestId('library-item')).toHaveCount(1) // city.mp4
    await picker.getByTestId('library-search').fill('')
    await picker.locator('[data-asset-id="a2"]').first().click()
    await picker.locator('[data-asset-id="a1"]').first().click()
    await expect(picker.locator('[data-asset-id="a1"]').first()).toHaveAccessibleName(/^2\. beach/)
    await page.getByTestId('library-confirm').click()
    await expect(page).toHaveURL(new RegExp(`/p/${NEW_ID}`))
    await expect
      .poll(() => mainOf(lastSave(mock, NEW_ID)).map((c) => ('assetId' in c ? c.assetId : '')), {
        timeout: 20_000,
      })
      .toEqual(['a2', 'a1'])
    expect(mock.uploads).toEqual([])
  })

  test('Auto edit → From your library → the reel is cut without uploading', async ({ page }) => {
    const mock = await mockApi(page, { assets: [video('a1'), video('a2')] })
    await page.goto('/')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-library').click()
    const picker = page.getByTestId('library-picker')
    await picker.locator('[data-asset-id="a1"]').first().click()
    await picker.locator('[data-asset-id="a2"]').first().click()
    await page.getByTestId('library-confirm').click()
    await page.getByTestId('autoedit-start').click()
    await expect(page).toHaveURL(new RegExp(`/p/${NEW_ID}`))
    await expect.poll(() => mock.jobKinds, { timeout: 30_000 }).toContain('highlights')
    await expect
      .poll(
        () =>
          mainOf(lastSave(mock, NEW_ID))
            .map((c) => ('assetId' in c ? c.assetId : ''))
            // A long moment may be two cuts of the same clip.
            .filter((id, i, all) => id !== all[i - 1]),
        { timeout: 30_000 },
      )
      .toEqual(['a2', 'a1'])
    expect(mock.uploads).toEqual([])
  })

  test('project card → Make another reel from these', async ({ page }) => {
    const mock = await mockApi(page, {
      projects: { [PROJECT_ID]: project(PROJECT_ID, ['a1', 'a2', 'a1']) },
      assets: [video('a1'), video('a2')],
    })
    await page.goto('/')
    await page.getByRole('button', { name: 'Options for Chat e2e' }).click()
    await page.getByTestId('project-remake').click()
    await page.getByRole('radio', { name: 'Just the clips' }).click()
    await page.getByTestId('remake-start').click()
    await expect(page).toHaveURL(new RegExp(`/p/${NEW_ID}`))
    expect(mock.remakes).toBe(1)
    expect(mock.uploads).toEqual([])
  })
})
