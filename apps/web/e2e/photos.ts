import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'

/** `n` different photos, drawn by the browser itself. */
export const photos = async (page: Page, n: number, tag: string) => {
  const urls = await page.evaluate(
    ([count, seed]) => {
      const c = document.createElement('canvas')
      c.width = 360
      c.height = 480
      const g = c.getContext('2d')!
      return Array.from({ length: count }, (_, i) => {
        g.fillStyle = `hsl(${(i * 47 + seed) % 360} 70% 45%)`
        g.fillRect(0, 0, c.width, c.height)
        g.fillStyle = '#fff'
        g.font = '200px sans-serif'
        g.fillText(String(i + 1), 60, 310)
        return c.toDataURL('image/jpeg', 0.9)
      })
    },
    [n, tag.length * 13 + Math.floor(Math.random() * 300)] as const,
  )
  return urls.map((u, i) => ({
    name: `${tag}-${i + 1}.jpg`,
    mimeType: 'image/jpeg',
    // Never the same bytes twice: the host does not take a photo it already has.
    buffer: Buffer.concat([
      Buffer.from(u.slice(u.indexOf(',') + 1), 'base64'),
      Buffer.from(randomUUID()),
    ]),
  }))
}

/** A host that does not make reels itself: the app does it, as with an older host. */
export const editsHere = (page: Page) =>
  page.route(/\/api\/projects\/[^/]+\/make$/, (route) =>
    route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'none' } } }),
  )
