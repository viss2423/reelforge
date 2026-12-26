/**
 * A photo from a phone looks in the preview the way it does in the photo library: its fine detail
 * is there and its colours are those it was taken in. Measured on the screen itself.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Project } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { createProject, expect, isDesktop, test } from './fixtures.ts'

test.use({ serviceWorkers: 'block' })

test('photos are sharp and true to colour in the preview', async ({ pairedPage: page }, info) => {
  test.skip(isDesktop(page), 'phones')
  const project = await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByRole('button', { name: 'Add clips' }).last().click()
  const bytes = Buffer.concat([await readFile(FLOW_MEDIA.photo), Buffer.from(randomUUID())])
  const name = `phone-${info.project.name}-${info.retry}.jpg`
  await page
    .getByTestId('library-upload')
    .setInputFiles({ name, mimeType: 'image/jpeg', buffer: bytes })
  /** How far apart light and dark lines are in the upper part, and the tone of the lower one. */
  const measure = (picture: Buffer, type: string) =>
    page.evaluate(
      async ([data, mime]) => {
        const blob = await (await fetch(`data:${mime};base64,${data}`)).blob()
        const bmp = await createImageBitmap(blob)
        const c = document.createElement('canvas')
        c.width = bmp.width
        c.height = bmp.height
        const g = c.getContext('2d')!
        g.drawImage(bmp, 0, 0)
        const row = g.getImageData(c.width * 0.3, c.height * 0.42, c.width * 0.4, 1).data
        const light = Array.from({ length: row.length / 4 }, (_, i) => row[i * 4]!).toSorted(
          (x, y) => x - y,
        )
        const at = (q: number) => light[Math.floor(q * (light.length - 1))]!
        const [r, gr, b] = g.getImageData(c.width * 0.5, c.height * 0.56, 1, 1).data
        return { lines: at(0.9) - at(0.1), tone: [r!, gr!, b!] }
      },
      [picture.toString('base64'), type] as const,
    )
  const preview = page.getByTestId('preview-canvas')
  const look = async () => measure(await preview.screenshot(), 'image/png')
  const lines = async () => (await look()).lines
  // Added, all of it is there, and its lines are little more than two pixels of the phone apart.
  const saved = async () =>
    Project.parse(await (await page.request.get(`/api/projects/${project}`)).json())
  const photo = (p: Project) => p.tracks.find((t) => t.kind === 'main')?.clips[0]
  await expect
    .poll(async () => photo(await saved()), { timeout: 30_000 })
    .toMatchObject({ type: 'image', fit: 'contain' })
  await expect.poll(lines, { timeout: 30_000 }).toBeGreaterThan(85)
  // On all of the canvas they are further apart, and as clear as they can be.
  const p = await saved()
  Object.assign(photo(p)!, { fit: 'cover' })
  const put = await page.request.put(`/api/projects/${project}`, {
    data: { project: p, expectedRevision: p.revision, deviceId: 'e2e' },
  })
  expect(put.ok(), await put.text()).toBe(true)
  await page.reload()
  await expect.poll(lines, { timeout: 30_000 }).toBeGreaterThan(125)
  const { tone } = await look()
  // Display P3 (208, 128, 96) as every other screen shows it; without the profile: 208.
  for (const [i, want] of [221, 123, 89].entries())
    expect(Math.abs(tone[i]! - want), tone.join()).toBeLessThan(7)

  // The thumbnail would not pass: the lines are gone in it.
  const assets = (await (await page.request.get('/api/assets')).json()) as {
    id: string
    name: string
  }[]
  const { id } = assets.find((x) => x.name === name)!
  const poster = await page.request.get(`/api/assets/${id}/poster.jpg`)
  expect((await measure(await poster.body(), 'image/jpeg')).lines).toBeLessThan(40)
})
