/**
 * A phone stores a photo it took upright on its side, with a note how to turn it. It keeps its
 * shape in the player and in the lists: a disc in it is round, whatever the note says.
 */
import type { Page } from '@playwright/test'
import { createProject, expect, isDesktop, test } from './fixtures.ts'

test.use({ serviceWorkers: 'block' })

/** A disc on an upright photo, stored the way a camera that writes this orientation has it. */
const discPhoto = async (page: Page, o: number): Promise<Buffer> => {
  const url = await page.evaluate((how) => {
    const seen = document.createElement('canvas')
    seen.width = 600
    seen.height = 800
    const g = seen.getContext('2d')!
    g.fillStyle = '#203080'
    g.fillRect(0, 0, 600, 800)
    // Never the same picture twice: the host does not take a photo it already has.
    g.fillStyle = `rgb(32 48 ${100 + Math.floor(Math.random() * 40)})`
    g.fillRect(0, 780, 600, 20)
    g.fillStyle = '#e61e1e'
    g.beginPath()
    g.arc(300, 330, 150, 0, 7)
    g.fill()
    const lying = how >= 5
    const c = document.createElement('canvas')
    c.width = lying ? 800 : 600
    c.height = lying ? 600 : 800
    const s = c.getContext('2d')!
    // Where the seen point (x, y) is in the file.
    const place: Record<number, [number, number, number, number, number, number]> = {
      1: [1, 0, 0, 1, 0, 0],
      2: [-1, 0, 0, 1, 600, 0],
      3: [-1, 0, 0, -1, 600, 800],
      4: [1, 0, 0, -1, 0, 800],
      5: [0, 1, 1, 0, 0, 0],
      6: [0, -1, 1, 0, 0, 600],
      7: [0, -1, -1, 0, 800, 600],
      8: [0, 1, -1, 0, 800, 0],
    }
    s.setTransform(...place[how]!)
    s.drawImage(seen, 0, 0)
    return c.toDataURL('image/jpeg', 0.95)
  }, o)
  const jpeg = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
  const note = Buffer.from(
    'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
    'hex',
  )
  note.writeUInt16LE(o, 28)
  return Buffer.concat([jpeg.subarray(0, 2), note, jpeg.subarray(2)])
}

/** How wide the red disc is for its height (1: round), as a share of the picture's width too. */
const disc = (page: Page, picture: Buffer, type: string) =>
  page.evaluate(
    async ([data, mime]) => {
      const blob = await (await fetch(`data:${mime};base64,${data}`)).blob()
      const bmp = await createImageBitmap(blob)
      const c = document.createElement('canvas')
      c.width = bmp.width
      c.height = bmp.height
      const g = c.getContext('2d')!
      g.drawImage(bmp, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let [n, sx, sy, xx, yy] = [0, 0, 0, 0, 0]
      for (let y = 0, i = 0; y < c.height; y++)
        for (let x = 0; x < c.width; x++, i += 4) {
          if (d[i]! < 130 || d[i + 1]! > 110 || d[i + 2]! > 110) continue
          n++
          sx += x
          sy += y
          xx += x * x
          yy += y * y
        }
      const wide = Math.sqrt(xx / n - (sx / n) ** 2)
      return {
        n,
        tall: c.height > c.width,
        shape: wide / Math.sqrt(yy / n - (sy / n) ** 2),
        width: (4 * wide) / c.width,
      }
    },
    [picture.toString('base64'), type] as const,
  )

test('a disc in a photo is round, however the phone held it', async ({ pairedPage: page }) => {
  test.skip(isDesktop(page), 'phones')
  test.setTimeout(120_000)
  for (const o of [6, 1, 2, 3, 4, 5, 7, 8]) {
    await createProject(page)
    await page.getByRole('radio', { name: 'AI', exact: true }).click()
    await page.getByRole('button', { name: 'Add clips' }).last().click()
    const name = `held-${o}-${Math.random().toString(36).slice(2)}.jpg`
    const buffer = await discPhoto(page, o)
    await page.getByTestId('library-upload').setInputFiles({ name, mimeType: 'image/jpeg', buffer })
    const preview = page.getByTestId('preview-canvas')
    const look = async () => disc(page, await preview.screenshot(), 'image/png')
    // 300 of 800 high, filling the frame: two thirds of its width.
    await expect
      .poll(async () => Math.abs((await look()).width - 2 / 3), { timeout: 30_000 })
      .toBeLessThan(0.03)
    expect(Math.abs((await look()).shape - 1), `player, ${o}`).toBeLessThan(0.01)

    type Row = { id: string; name: string; width?: number; height?: number; thumbnails: string }
    const row = async () =>
      ((await (await page.request.get('/api/assets')).json()) as Row[]).find((x) => x.name === name)
    await expect.poll(async () => (await row())?.thumbnails, { timeout: 30_000 }).toBe('ready')
    const { id, width, height } = (await row())!
    expect([width, height], `library, ${o}`).toEqual([600, 800])
    for (const file of ['poster.jpg', 'photo?side=1440']) {
      const res = await page.request.get(`/api/assets/${id}/${file}`)
      const d = await disc(page, await res.body(), 'image/jpeg')
      expect(d.tall, `${file}, ${o}`).toBe(true)
      expect(Math.abs(d.shape - 1), `${file}, ${o}`).toBeLessThan(0.01)
    }
  }
})
