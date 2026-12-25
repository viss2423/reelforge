/**
 * A photo from a phone looks in the preview the way it does in the photo library: its fine detail
 * is there and its colours are those it was taken in. Measured on the screen itself.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { FLOW_MEDIA } from './env.ts'
import { createProject, expect, isDesktop, test } from './fixtures.ts'

test.use({ serviceWorkers: 'block' })

test('photos are sharp and true to colour in the preview', async ({ pairedPage: page }, info) => {
  test.skip(isDesktop(page), 'phones')
  await createProject(page)
  await page.getByRole('radio', { name: 'AI', exact: true }).click()
  await page.getByRole('button', { name: 'Add clips' }).last().click()
  const bytes = Buffer.concat([await readFile(FLOW_MEDIA.photo), Buffer.from(randomUUID())])
  const name = `phone-${info.project.name}-${info.retry}.jpg`
  await page
    .getByTestId('library-upload')
    .setInputFiles({ name, mimeType: 'image/jpeg', buffer: bytes })
  const preview = page.getByTestId('preview-canvas')
  const look = async () => {
    const png = (await preview.screenshot()).toString('base64')
    return page.evaluate(async (data) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob()
      const bmp = await createImageBitmap(blob)
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const g = c.getContext('2d')!
      g.drawImage(bmp, 0, 0)
      // Lines: how far apart light and dark are along a row through the upper part.
      const row = g.getImageData(c.width * 0.3, c.height * 0.42, c.width * 0.4, 1).data
      const light = Array.from({ length: row.length / 4 }, (_, i) => row[i * 4]!).toSorted(
        (a, b) => a - b,
      )
      const at = (q: number) => light[Math.floor(q * (light.length - 1))]!
      const [r, gr, b] = g.getImageData(c.width * 0.5, c.height * 0.56, 1, 1).data
      return { lines: at(0.9) - at(0.1), tone: [r!, gr!, b!] }
    }, png)
  }
  // The thumbnail shows an even grey here.
  await expect.poll(async () => (await look()).lines, { timeout: 30_000 }).toBeGreaterThan(110)
  const { tone } = await look()
  // Display P3 (208, 128, 96) as every other screen shows it; without the profile: 208.
  for (const [i, want] of [221, 123, 89].entries())
    expect(Math.abs(tone[i]! - want), tone.join()).toBeLessThan(7)
})
