/** Text in the paused preview: a reel must look finished the moment it opens. */
import { Project } from '@reelforge/core'
import { expect, test } from './fixtures.ts'
import { brightFraction, grayPng } from './media.ts'

test('text shows in the preview as soon as the reel opens', async ({
  pairedPage: page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', "Playwright's WebKit has no Web Audio or WebCodecs")
  const created = await page.request.post('/api/projects', { data: { name: 'Text on open' } })
  expect(created.ok()).toBe(true)
  const project = Project.parse(await created.json())
  const raw = structuredClone(project) as unknown as { tracks: unknown[] }
  raw.tracks.push({
    id: 'text-open',
    kind: 'text',
    clips: [{ id: 'open', type: 'text', text: 'HELLO THERE', start: 0, duration: 3_000_000 }],
  })
  const saved = await page.request.put(`/api/projects/${project.id}`, {
    data: {
      project: Project.parse(raw),
      expectedRevision: project.revision,
      deviceId: 'e2e-text',
    },
  })
  expect(saved.ok(), await saved.text()).toBe(true)

  await page.goto(`/p/${project.id}`)
  const preview = page.getByTestId('preview-canvas')
  await expect(preview).toBeVisible()
  // Nothing is pressed, and there is no footage: every light pixel is the text.
  const textPixels = async (): Promise<number> => {
    const shot = await grayPng(await preview.screenshot(), 90, 160)
    // The middle band, clear of the corners where the page shows through.
    return brightFraction(shot, 50, 110)
  }
  await expect.poll(textPixels, { timeout: 20_000 }).toBeGreaterThan(0.001)
})
