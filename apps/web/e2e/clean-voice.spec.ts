/**
 * Clean voice through the real UI (AI tab → More tools → Clean audio → Clean voice), with the
 * API mocked: the host reports the DeepFilterNet3 model and the asset already carries a ready
 * rendering, so no job runs. The switch turns `audio.cleanVoice` on for every voice clip in
 * one step (read back from the autosave PUT) and off again.
 */
import { expect, test, type Page } from '@playwright/test'
import { Asset, Project, sec, type Clip } from '@reelforge/core'

const PROJECT_ID = 'clean-voice-e2e'
const created = '2026-01-01T00:00:00.000Z'

const video = Asset.parse({
  id: 'v1',
  kind: 'video',
  name: 'talk.mp4',
  size: 1000,
  mime: 'video/mp4',
  createdAt: created,
  duration: sec(20),
  width: 1080,
  height: 1920,
  hasVideo: true,
  hasAudio: true,
  proxy: 'ready',
  cleanVoice: { status: 'ready', model: 'deepfilternet3', version: 1 },
})

const project = Project.parse({
  id: PROJECT_ID,
  name: 'Clean voice e2e',
  createdAt: created,
  updatedAt: created,
  revision: 1,
  tracks: [
    {
      id: 'main',
      kind: 'main',
      clips: [
        { id: 'c0', type: 'video', assetId: 'v1', start: 0, duration: sec(3), in: 0 },
        { id: 'c1', type: 'video', assetId: 'v1', start: sec(3), duration: sec(3), in: sec(5) },
      ],
    },
    { id: 'text', kind: 'text', clips: [] },
  ],
})

const mockApi = async (page: Page): Promise<Project[]> => {
  const saves: Project[] = []
  let revision = project.revision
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
    if (pathname === `/api/projects/${PROJECT_ID}`) {
      if (req.method() === 'PUT') {
        saves.push((req.postDataJSON() as { project: Project }).project)
        revision++
        return json({ revision })
      }
      return json({ ...project, revision })
    }
    if (pathname === '/api/health') return json({ ok: true, version: 'e2e' })
    if (pathname === '/api/assets') return json([video])
    if (pathname === '/api/assets/v1') return json(video)
    if (pathname === '/api/system')
      return json({
        version: 'e2e',
        toolchain: { models: { shots: true, cleanVoice: true }, llm: { installed: false } },
      })
    if (pathname === '/api/projects' || pathname === '/api/jobs') return json([])
    if (pathname === '/api/packs')
      return json({
        index: { version: '1', updatedAt: created, packs: [], fonts: [] },
        manifests: [],
      })
    return json({ error: 'not found' }, 404)
  })
  return saves
}

const mainClips = (p: Project | undefined): Clip[] =>
  p?.tracks.find((t) => t.kind === 'main')?.clips ?? []
const cleanFlags = (p: Project | undefined): boolean[] =>
  mainClips(p).map((c) => c.type === 'video' && c.audio.cleanVoice)

test.use({ serviceWorkers: 'block' })

test.describe('clean voice', () => {
  test('the Clean voice switch turns the AI voice on and off for every voice clip', async ({
    page,
  }) => {
    const saves = await mockApi(page)
    await page.goto(`/p/${PROJECT_ID}`)
    await expect(page.getByTestId('timeline')).toBeVisible()
    await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="ai"]').click()
    await page.getByRole('button', { name: 'More tools' }).click()
    await page.getByRole('button', { name: 'Clean audio' }).click()
    const sw = page.getByRole('switch', { name: /Clean voice/ })
    await expect(sw).toBeEnabled()
    await sw.click()
    await expect.poll(() => cleanFlags(saves.at(-1)), { timeout: 15_000 }).toEqual([true, true])
    await expect(sw).toBeChecked()
    await sw.click()
    await expect.poll(() => cleanFlags(saves.at(-1)), { timeout: 15_000 }).toEqual([false, false])
  })
})
