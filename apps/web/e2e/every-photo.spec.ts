/**
 * "I gave it 12 photos and the reel has 8": against the real server, with real pictures, every
 * photo put in is in the reel, at the length asked for, however tight. The same from a song
 * picked in Trending, edited by AI and laid out in Pro.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { probe, integratedLoudness, grayFrameAt } from './media.ts'
import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { mainTrackLayout, PackManifest, Project, reelLength } from '@reelforge/core'
import { expect, test } from './fixtures.ts'
import { FLOW_MEDIA } from './env.ts'
import { mp4Fixture } from './media-fixture.ts'
import { editsHere } from './photos.ts'

test.use({ serviceWorkers: 'block' })
test.setTimeout(300_000)

/** `n` different photos, drawn by the browser itself. */
const photos = async (page: Page, n: number) => {
  const urls = await page.evaluate((count) => {
    const c = document.createElement('canvas')
    c.width = 720
    c.height = 960
    const g = c.getContext('2d')!
    return Array.from({ length: count }, (_, i) => {
      g.fillStyle = `hsl(${(i * 47) % 360} 70% 45%)`
      g.fillRect(0, 0, c.width, c.height)
      g.fillStyle = '#fff'
      g.font = '400px sans-serif'
      g.fillText(String(i + 1), 120, 620)
      return c.toDataURL('image/jpeg', 0.9)
    })
  }, n)
  return urls.map((u, i) => ({
    name: `photo-${i + 1}.jpg`,
    mimeType: 'image/jpeg',
    buffer: Buffer.from(u.slice(u.indexOf(',') + 1), 'base64'),
  }))
}

const makeReel = async (
  page: Page,
  o: { n: number; seconds: number; by: 'AI' | 'Pro'; soundtrack?: boolean; picked?: boolean },
) => {
  if (!o.picked) await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, o.n))
  await page
    .getByRole('radiogroup', { name: 'Who edits' })
    .getByRole('radio', { name: o.by })
    .click()
  if (o.seconds > 15) {
    await page.getByRole('radio', { name: 'Custom' }).click()
    const input = page.getByTestId('length-custom')
    await input.fill(String(o.seconds))
    await input.blur()
  } else await page.getByRole('radio', { name: `${o.seconds} s`, exact: true }).click()
  if (o.soundtrack) {
    await page.getByRole('button', { name: /Song & topic/ }).click()
    await page
      .getByTestId('autoedit-music')
      .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'chosen-song.m4a', 'audio/mp4'))
  }
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByText(new RegExp(`All ${o.n} clips`)).first()).toBeVisible({
    timeout: 200_000,
  })
  const id = /\/p\/([^/?#]+)/.exec(page.url())![1]
  const saved = async () =>
    Project.parse(await (await page.request.get(`/api/projects/${id}`)).json())
  const pictures = (p: Project) =>
    p.tracks
      .find((t) => t.kind === 'main')!
      .clips.flatMap((c) => (c.type === 'image' ? [c.assetId] : []))
  // The finished reel, not the plain row of photos it started from.
  await expect
    .poll(async () => Math.abs(reelLength(await saved()) / 1e6 - o.seconds), { timeout: 30_000 })
    .toBeLessThan(0.1)
  const p = await saved()
  expect(new Set(pictures(p)).size, 'every photo is in the reel').toBe(o.n)
  await expect(page.getByRole('radio', { name: 'Pro', exact: true })).toBeChecked({
    checked: o.by === 'Pro',
  })
  return p
}

for (const [n, seconds] of [
  [12, 10],
  [15, 5],
] as const)
  test(`AI edit of ${n} photos in ${seconds} s keeps every one`, async ({ pairedPage: page }) => {
    await page.goto('/')
    await page.getByTestId('auto-edit').click()
    await makeReel(page, { n, seconds, by: 'AI' })
  })

for (const [n, seconds] of [
  [100, 5],
  [30, 60],
] as const)
  test(`AI with music keeps ${n} photos in exactly ${seconds} s`, async ({ pairedPage: page }) => {
    await page.goto('/')
    await page.getByTestId('auto-edit').click()
    const p = await makeReel(page, { n, seconds, by: 'AI', soundtrack: true })
    expect(reelLength(p)).toBe(seconds * 1_000_000)
    const clips = p.tracks.flatMap((t) => t.clips)
    expect(clips.filter((c) => c.type === 'audio' && c.role === 'music')).toHaveLength(1)
    if (n === 100) {
      const tiles = clips.flatMap((c) =>
        c.type === 'image' && c.name?.endsWith('Contact sheet') && c.duration >= 300_000
          ? [c.assetId]
          : [],
      )
      expect(new Set(tiles).size).toBe(n)
    }
  })

test('Pro keeps the chosen song under the pictures after shortening a reel', async ({
  pairedPage: page,
}) => {
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  const project = await makeReel(page, { n: 6, seconds: 5, by: 'Pro', soundtrack: true })
  const music = project.tracks.flatMap((t) =>
    t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
  )
  expect(music).toHaveLength(1)
  expect(music[0]).toMatchObject({ start: 0, duration: 5_000_000 })
})

const song = {
  title: 'Dracula',
  artist: 'Tame Impala',
  bpm: 120,
  measured: true,
  weight: 1,
  sources: ['tiktok-songs'],
  platforms: ['tiktok'],
}

for (const by of ['AI', 'Pro'] as const)
  test(`A trending song becomes a reel, ${by}: 15 photos, 5 s, cut to the song`, async ({
    pairedPage: page,
  }) => {
    // The charts change daily: only the list itself is fixed here.
    await page.route(
      (u) => u.pathname === '/api/trends',
      async (route) => {
        const real = (await (await route.fetch()).json()) as object
        await route.fulfill({
          json: { ...real, generatedAt: new Date().toISOString(), sounds: [song] },
        })
      },
    )
    await page.goto('/trending')
    await page.getByRole('button', { name: /^Make a reel to Dracula/ }).click()
    await expect(page.getByTestId('autoedit-song')).toContainText('Dracula')
    await page.getByRole('radio', { name: 'Add in Instagram' }).click()
    const p = await makeReel(page, { n: 15, seconds: 5, by })
    // 120 BPM: a cut belongs on a beat or halfway to the next (every 0.25 s), give or take a frame.
    // On screen, that is: a transition is cut to the beat by its middle.
    const cuts = mainTrackLayout(p)
      .slice(1)
      .map((e) => (e.start + e.overlap / 2) / 1e6)
    const onBeat = cuts.filter((t) => Math.abs(t - Math.round(t * 4) / 4) < 0.04)
    expect(onBeat.length / cuts.length, `cuts ${cuts.join(' ')}`).toBeGreaterThan(0.75)
  })

/** Sends a file through the app's own upload API and returns the asset the host made of it. */
const upload = async (page: Page, file: string, name: string): Promise<object> => {
  const body = await readFile(file)
  const made = await page.request.post('/api/uploads', {
    data: { name, size: body.length, mime: 'audio/mp4' },
  })
  expect(made.ok()).toBe(true)
  const { uploadId: id } = (await made.json()) as { uploadId: string }
  await page.request.put(`/api/uploads/${id}/chunks/0`, {
    data: body,
    headers: { 'content-type': 'application/octet-stream' },
  })
  return (await (await page.request.post(`/api/uploads/${id}/complete`)).json()) as object
}

for (const by of ['AI', 'Pro'] as const)
  test(`A recording picked in Trending is the music of the reel, ${by}`, async ({
    pairedPage: page,
  }) => {
    await page.route(
      (u) => u.pathname === '/api/trends',
      async (route) => {
        const real = (await (await route.fetch()).json()) as object
        await route.fulfill({
          json: { ...real, generatedAt: new Date().toISOString(), sounds: [song] },
        })
      },
    )
    // The catalogues are online, so the list and the download are stood in for; the song
    // itself is a real asset on the host.
    await page.route('**/api/music/available', (route) =>
      route.fulfill({
        json: [
          {
            id: 'x:1',
            title: 'Blue Road',
            artist: 'Violet',
            duration: 16e6,
            bpm: 120,
            genres: [],
            tags: [],
          },
        ],
      }),
    )
    let assetId = ''
    await page.route('**/api/music/import', async (route) => {
      expect(route.request().postDataJSON()).toMatchObject({ trackId: 'x:1' })
      const asset = (await upload(page, FLOW_MEDIA.music, `blue-road-${by}.m4a`)) as { id: string }
      assetId = asset.id
      await route.fulfill({
        status: 201,
        json: { asset, bpm: 120, beats: [0], downbeats: [0], section: { start: 0, end: 5e6 } },
      })
    })
    await page.goto('/trending')
    await page.getByRole('button', { name: 'Use Blue Road by Violet' }).click()
    await expect(page.getByTestId('chosen-recording')).toContainText('Blue Road')
    const p = await makeReel(page, { n: 6, seconds: 5, by })
    const music = p.tracks.flatMap((t) =>
      t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
    )
    expect(music).toHaveLength(1)
    expect(music[0]).toMatchObject({ assetId, start: 0, duration: 5_000_000 })
  })

test('Remix previews another template and idea, then restores the previous combination', async ({
  pairedPage: page,
}) => {
  await page.goto('/')
  const card = page
    .getByTestId('template-carousel')
    .getByRole('button', { name: /^Use template / })
    .first()
  await expect(card).toBeAttached()
  const title = (await card.getAttribute('aria-label'))!.slice('Use template '.length)
  await card.click()
  await page.getByTestId('template-clips').setInputFiles(await photos(page, 7))
  const autoEdit = page.getByTestId('template-autoedit')
  await expect(autoEdit).toContainText('7', { timeout: 60000 })
  await expect(page.getByTestId('template-manual')).toBeEnabled()
  await autoEdit.click()
  await expect(page.getByTestId('autoedit-template')).toContainText(title)
  await expect(page.getByTestId('autoedit-start')).toContainText('7 clips')
  const original = await makeReel(page, { n: 7, seconds: 10, by: 'AI', picked: true })
  const saved = async () =>
    Project.parse(await (await page.request.get(`/api/projects/${original.id}`)).json())
  // The cuts, and what is laid over them: two formats may share a rhythm.
  const cuts = (p: Project) => [
    ...mainTrackLayout(p).map(({ clip, start }) => [start, clip.duration, clip.transitionIn?.type]),
    ...p.tracks
      .filter((t) => t.kind === 'overlay')
      .flatMap((t) => t.clips.map((c) => [c.name, c.start, c.duration])),
  ]
  const photoIds = (p: Project) =>
    p.tracks
      .find((t) => t.kind === 'main')!
      .clips.flatMap((c) => (c.type === 'image' ? [c.assetId] : []))
      .toSorted()
  const open = page.getByTestId('autoedit-remix')
  await expect(open).toBeInViewport({ ratio: 0.95 })
  await open.click()
  const sheet = page.getByTestId('remix-sheet')
  const applied = page.getByTestId('remix-apply')
  const template = sheet.getByTestId('remix-template')
  const selectedIdea = sheet.locator('[data-testid="remix-idea"][aria-pressed=true]')
  await expect(sheet).toBeVisible()
  await expect(applied).toBeDisabled()
  const originalIdea = await selectedIdea.innerText()
  const shots = sheet.getByTestId('remix-order').getByRole('listitem')
  await expect(shots).toHaveCount(7)
  await sheet.getByRole('button', { name: 'Loop the opening' }).click()
  await expect(shots).toHaveCount(8)
  await expect(shots.last().locator('img')).toHaveAttribute(
    'src',
    (await shots.first().locator('img').getAttribute('src'))!,
  )
  await sheet.getByRole('button', { name: originalIdea, exact: true }).click()
  await expect(template.locator('option:checked')).toHaveText(title)
  const originalTemplate = await template.inputValue()
  await sheet.getByRole('button', { name: 'Next template' }).click()
  await expect(template).not.toHaveValue(originalTemplate)
  const nextTemplate = await template.inputValue()
  await sheet.locator('[data-testid="remix-idea"][aria-pressed=false]').first().click()
  const nextIdea = await selectedIdea.innerText()
  expect(nextIdea).not.toBe(originalIdea)
  await expect(applied).toBeEnabled()
  await expect(applied).toBeInViewport({ ratio: 0.95 })
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await applied.click()
  await expect(sheet).toBeHidden()
  await expect.poll(async () => cuts(await saved()), { timeout: 30000 }).not.toEqual(cuts(original))
  const changed = await saved()
  expect(photoIds(changed)).toEqual(photoIds(original))
  expect(Math.abs(reelLength(changed) - reelLength(original))).toBeLessThan(100000)
  await open.click()
  await expect(template).toHaveValue(nextTemplate)
  await expect(selectedIdea).toHaveText(nextIdea)
  await sheet.getByTestId('remix-previous').click()
  await expect(sheet).toBeHidden()
  await expect.poll(async () => cuts(await saved()), { timeout: 30000 }).toEqual(cuts(original))
  await open.click()
  await expect(template).toHaveValue(originalTemplate)
  await expect(selectedIdea).toHaveText(originalIdea)
})

test('My file on an unmatched chart song makes a real music bed in AI mode', async ({
  pairedPage: page,
}) => {
  await page.route(
    (u) => u.pathname === '/api/trends',
    async (route) => {
      const real = (await (await route.fetch()).json()) as object
      await route.fulfill({
        json: {
          ...real,
          generatedAt: new Date().toISOString(),
          sounds: [{ ...song, title: 'My unmatched title' }],
        },
      })
    },
  )
  await page.goto('/trending')
  await page
    .getByTestId('chart-audio-file')
    .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, 'own-audio.m4a', 'audio/mp4'))
  await expect(page.getByTestId('chosen-audio')).toContainText('own-audio.m4a')
  const project = await makeReel(page, { n: 5, seconds: 5, by: 'AI' })
  const tracks = project.tracks.flatMap((t) =>
    t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
  )
  expect(tracks).toHaveLength(1)
  expect(tracks[0]).toMatchObject({ start: 0, duration: 5000000 })
  const assets = (await (await page.request.get('/api/assets')).json()) as {
    name: string
    id: string
  }[]
  expect(assets.find((a) => a.name === 'own-audio.m4a')?.id).toBe(
    (tracks[0] as { assetId: string }).assetId,
  )
})

test('A real reference video supplies cuts without entering the picture or soundtrack', async ({
  pairedPage: page,
}, info) => {
  const buffer = execFileSync(process.env.FFMPEG ?? 'ffmpeg', [
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=black:s=160x256:r=30:d=1[a];color=white:s=160x256:r=30:d=3[b];color=black:s=160x256:r=30:d=1[c];[a][b][c]concat=n=3:v=1:a=0',
    '-c:v',
    'libx264',
    '-threads',
    '1',
    '-movflags',
    'frag_keyframe+empty_moov',
    '-f',
    'mp4',
    'pipe:1',
  ])
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 3))
  await page.getByTestId('reference-toggle').click()
  await page
    .getByTestId('reference-file')
    .setInputFiles({ name: 'editor-example.mp4', mimeType: 'video/mp4', buffer })
  await expect(page.getByTestId('reference-ready')).toContainText('3 shots', { timeout: 60000 })
  await page.getByRole('button', { name: 'Save timing on device' }).click()
  const p = await makeReel(page, { n: 3, seconds: 10, by: 'AI', picked: true, soundtrack: true })
  const layout = mainTrackLayout(p)
  expect(layout.map((e) => e.clip.type)).toEqual(['image', 'image', 'image'])
  expect(layout[1]!.start / 1e6).toBeCloseTo(2, 0)
  expect(layout[2]!.start / 1e6).toBeCloseTo(8, 0)
  const audio = p.tracks.flatMap((t) =>
    t.clips.filter((c) => c.type === 'audio' && c.role === 'music'),
  )
  expect(audio).toHaveLength(1)
  await page.getByTestId('autoedit-remix').click()
  const sheet = page.getByTestId('remix-sheet')
  await expect(sheet.getByTestId('remix-template').locator('option:checked')).toContainText(
    'editor-example',
  )
  await sheet.getByTestId('reference-toggle').click()
  await expect(sheet.getByRole('button', { name: 'editor-example · 3 shots' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByTestId('export-open').click()
  await page.getByRole('button', { name: 'Advanced', expanded: false }).click()
  await page.getByRole('radiogroup', { name: 'Resolution' }).getByText('720p').click()
  await page
    .getByRole('radiogroup', { name: 'Encoder' })
    .getByRole('radio', { name: 'CPU' })
    .click()
  await page.getByTestId('export-start').click()
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 120000 })
  const href = await page.getByTestId('export-download').getAttribute('href')
  const response = await page.request.get(href!)
  expect(response.status()).toBe(200)
  const mp4 = info.outputPath('reference.mp4')
  await writeFile(mp4, await response.body())
  const meta = await probe(mp4)
  expect(meta.video).toMatchObject({ width: 720, height: 1280, codec: 'h264' })
  expect(meta.audio?.codec).toBe('aac')
  expect(meta.duration).toBeCloseTo(10, 1)
  expect(await integratedLoudness(mp4)).toBeGreaterThan(-35)
  const frames = await Promise.all([1, 5, 9].map((t) => grayFrameAt(mp4, t, 720, 1280)))
  const means = frames.map((f) => f.data.reduce((sum, v) => sum + v, 0) / f.data.length)
  expect(means.every((mean) => mean > 12 && mean < 242)).toBe(true)
  expect(Math.max(...means) - Math.min(...means)).toBeGreaterThan(10)
})

test('Auto applies a social format and Try another changes the cut but keeps the song', async ({
  pairedPage: page,
}) => {
  // The formats are stood in for in the browser, so the edit has to be made there.
  await editsHere(page)
  await page.route('**/api/packs', async (route) => {
    const response = await route.fetch()
    const data: { manifests: Record<string, { id: string }> } = await response.json()
    const live = PackManifest.parse({
      id: 'trending-live',
      version: '1',
      name: 'Live',
      curatedAt: '2026-12-18',
      templates: [
        {
          id: 'social-year',
          name: 'Year in review',
          trendScore: 91,
          tags: ['instagram', 'cut-recap', 'year-in-review', 'photo-dump'],
          slots: [2, 4, 2, 2, 4, 1, 1, 2, 4, 2, 2, 6].map((d) => ({ duration: d * 500000 })),
        },
        {
          id: 'social-busy',
          name: 'December really said',
          trendScore: 98,
          tags: ['instagram', 'cut-chaos', 'montage'],
          slots: [6, 3, 2, 1, 1, 3, 2, 1, 1, 4].map((d) => ({ duration: d * 500000 })),
        },
      ],
    })
    await route.fulfill({
      response,
      json: {
        ...data,
        manifests: [live, ...Object.values(data.manifests).filter((m) => m.id !== live.id)],
      },
    })
  })
  await page.goto('/')
  await page.getByTestId('auto-edit').click()
  const p = await makeReel(page, { n: 7, seconds: 15, by: 'AI', soundtrack: true })
  await expect(page.getByTestId('applied-format')).toContainText('Instagram · Year in review')
  // The recap's own strips: the cut after it may have layers of another idea.
  const bands = (q: Project) =>
    q.tracks
      .filter((t) => t.kind === 'overlay')
      .flatMap((t) => t.clips.filter((c) => c.name === 'Auto edit · Film strip'))
  const song = (q: Project) =>
    q.tracks.flatMap((t) =>
      t.clips.flatMap((c) => (c.type === 'audio' && c.role === 'music' ? [c.assetId] : [])),
    )
  expect(bands(p)).toHaveLength(2)
  expect(song(p)).toHaveLength(1)
  // The narrowest phones have it in the Auto edit tray only.
  const another = page.getByTestId('autoedit-another-bar')
  if (await another.isVisible()) await another.click()
  else {
    await page.getByTestId('chat-tool-auto-edit').click()
    await page.getByTestId('autoedit-another').click()
    await page.getByTestId('chat-tool-auto-edit').click()
  }
  await expect(page.getByTestId('applied-format')).toContainText('December really said')
  const saved = async () =>
    Project.parse(await (await page.request.get('/api/projects/' + p.id)).json())
  await expect.poll(async () => bands(await saved()).length).toBe(0)
  const next = await saved()
  expect(song(next)).toEqual(song(p))
  expect(mainTrackLayout(next).map((e) => e.start)).not.toEqual(
    mainTrackLayout(p).map((e) => e.start),
  )
  expect(reelLength(next)).toBe(15e6)
  await page.getByTestId('autoedit-remix').click()
  await expect(page.getByTestId('remix-source')).toContainText('Instagram')
})
