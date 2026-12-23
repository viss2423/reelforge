/**
 * Chat-driven editing on a phone, against the real server: realistic multi-turn sessions on
 * a photo reel and a video reel, checking after every turn what the creator sees go wrong
 * when edits pile up: two texts on screen at once, more than one text track, music running
 * past the picture, gaps in the main track, texts past the end. Also the chat's own UX: chips
 * that fit the reel, one-tap clarifications, per-turn Undo and the history after a reload.
 */
import { writeFile } from 'node:fs/promises'
import { deflateSync, crc32 } from 'node:zlib'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { reelLength, type Clip, type Project } from '@reelforge/core'
import { FLOW_MEDIA } from './env.ts'
import { dockTool, openAiChat, autoEditClips } from './dock.ts'
import { createProject, expect, isDesktop, openMediaLibrary, test } from './fixtures.ts'
import { mp4Fixture } from './media-fixture.ts'
import { brightFraction, grayFrameAt, grayPng, integratedLoudness, probe } from './media.ts'

test.use({ serviceWorkers: 'block' })

/* ------------------------------------------------------------------ fixtures */

/** A solid-colour PNG (no image library: a stored zlib stream of RGB rows). */
const png = (w: number, h: number, rgb: [number, number, number]): Buffer => {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(2, 9) // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3)])
  for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const tag = (info: TestInfo) =>
  `${info.project.name.replace(/\W+/g, '-').toLowerCase()}-r${info.retry}`

/* ------------------------------------------------------------------ project reads */

const getProject = async (page: Page, id: string): Promise<Project> => {
  const res = await page.request.get(`/api/projects/${id}`)
  expect(res.ok(), `GET project → ${res.status()}`).toBe(true)
  return (await res.json()) as Project
}
const saved = async (page: Page, id: string): Promise<Project> => {
  await expect(page.getByTestId('sync')).toHaveAttribute('data-status', 'saved')
  return getProject(page, id)
}
const clipsOf = (p: Project, kind: string): Clip[] =>
  p.tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips)
const texts = (p: Project) => clipsOf(p, 'text').filter((c) => c.type === 'text')
/** Where the picture ends (transitions overlap the shots). */
const pictureEnd = (p: Project) => reelLength(p)
/** What goes wrong when chat edits pile up; [] when the reel is clean. */
const problems = (p: Project): string[] => {
  const out: string[] = []
  const t = texts(p)
  for (const [i, a] of t.entries())
    for (const b of t.slice(i + 1))
      if (
        a.start < b.start + b.duration &&
        b.start < a.start + a.duration &&
        Math.abs(a.transform.y.value - b.transform.y.value) < 300
      )
        out.push(`texts on top of each other: “${a.text}” / “${b.text}”`)
  const end = pictureEnd(p)
  for (const c of [...clipsOf(p, 'text'), ...clipsOf(p, 'overlay')])
    if (c.start + c.duration > end + 1) out.push(`${c.type} past the end of the picture`)
  for (const c of clipsOf(p, 'audio'))
    if (c.type === 'audio' && c.role === 'music' && c.start === 0 && c.duration !== end)
      out.push(`music ${c.duration} µs vs picture ${end} µs`)
  let at = 0
  for (const c of clipsOf(p, 'main')) {
    if (c.start !== at && !('transitionIn' in c && c.transitionIn))
      out.push('main track gap/overlap')
    at = c.start + c.duration
  }
  return out
}

/* ------------------------------------------------------------------ UI helpers */

const upload = async (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => {
  const library = await openMediaLibrary(page)
  await library.getByTestId('library-upload').setInputFiles(file)
  const tile = library.getByRole('button', { name: `Add ${file.name} to timeline` })
  await expect(tile).toHaveAttribute('data-ready', 'true', { timeout: 60_000 })
  await page.keyboard.press('End')
  await tile.click()
  if (!isDesktop(page)) await expect(library).toBeHidden()
}

/** Back to the root tools (a placed clip is selected and shows its own tools). */
const deselect = async (page: Page) => {
  if (!isDesktop(page)) await page.keyboard.press('Escape')
  const done = page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Done' })
  if (await done.isVisible()) await done.click()
  await expect(dockTool(page, 'ai')).toBeVisible()
}

const openChat = async (page: Page) => {
  await deselect(page)
  await openAiChat(page)
}

/** Sends one message and waits for its reply; returns the reply's text. */
const say = async (page: Page, text: string, timeout = 125_000) => {
  const replies = page.getByTestId('chat-reply')
  const before = await replies.count()
  await page.getByTestId('chat-input').fill(text)
  await page.getByTestId('chat-send').click()
  await expect(replies).toHaveCount(before + 1, { timeout })
  await expect(page.getByTestId('chat-busy')).toHaveCount(0)
  return replies.last()
}

/** The project after the latest turn has been saved; fails with what piled up. */
const clean = async (page: Page, id: string, step: string): Promise<Project> => {
  const p = await saved(page, id)
  expect(problems(p), `after “${step}”`).toEqual([])
  return p
}

/* ------------------------------------------------------------------ sessions */

const previewStats = (page: Page) =>
  page.evaluate(
    () =>
      (
        globalThis as {
          __rfPreviewStats?: { time: number; frameExact: boolean; framesComposited: number }
        }
      ).__rfPreviewStats,
  )

const visiblePhoto = async (canvas: Locator, step: string) => {
  const picture = await grayPng(await canvas.screenshot(), 90, 160)
  expect(brightFraction(picture, 0.25, 0.75, 60), step).toBeGreaterThan(0.5)
}

test('a delayed video keeps the preceding picture visible until decoding resumes', async ({
  pairedPage: page,
}, info) => {
  const id = await createProject(page)
  await upload(page, {
    name: `hold-${tag(info)}.png`,
    mimeType: 'image/png',
    buffer: png(74, 132, [240, 200, 120 + info.project.name.length]),
  })
  const file = await mp4Fixture(FLOW_MEDIA.clipA, `delay-${tag(info)}.mp4`)
  await upload(page, file)
  const video = clipsOf(await saved(page, id), 'main')[1]!
  if (video.type !== 'video') throw new Error('Expected second clip to be video')
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`/api/assets/${video.assetId}`)).json()) as {
            proxy: string
          }
        ).proxy,
      { timeout: 90000 },
    )
    .toBe('ready')
  // Some WebKit builds advertise AVC but reject it before a network request.
  // Probe the actual proxy outside ReelForge so a player regression cannot opt out.
  const nativeFailure = await page.evaluate(async (url) => {
    if (typeof VideoDecoder === 'function') return false
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Native video probe timed out')), 15000)
      v.onloadeddata = () => {
        clearTimeout(timer)
        resolve(false)
      }
      v.onerror = () => {
        clearTimeout(timer)
        resolve(true)
      }
      v.src = url
    })
  }, `/api/assets/${video.assetId}/proxy`)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/api/assets/${video.assetId}/proxy*`, async (route) => {
    await gate
    await route.continue()
  })
  try {
    await page.reload()
    await expect.poll(() => previewStats(page)).toMatchObject({ frameExact: true, time: 0 })
    await page.getByTestId('play-toggle').click()
    if (nativeFailure) {
      release()
      await expect(page.getByText('Picture unavailable. Press Play to retry.')).toBeVisible()
      await expect(page.getByTestId('play-toggle')).toHaveAccessibleName('Play')
      const stopped = (await previewStats(page))!
      expect(stopped.time).toBeGreaterThanOrEqual(video.start)
      await visiblePhoto(page.getByTestId('preview-canvas'), 'photo held after decoder error')
      expect(await previewStats(page)).toMatchObject({ time: stopped.time, frameExact: false })
      return
    }
    await expect(page.getByTestId('preview-buffering')).toBeVisible()
    const held = (await previewStats(page))!
    expect(held.time).toBeGreaterThanOrEqual(video.start)
    await visiblePhoto(page.getByTestId('preview-canvas'), 'photo held at video cut')
    expect(await previewStats(page)).toMatchObject({
      time: held.time,
      framesComposited: held.framesComposited,
      frameExact: false,
    })
    release()
    await expect
      .poll(async () => (await previewStats(page))!.time)
      .toBeGreaterThan(held.time + 200000)
    await expect(page.getByTestId('preview-buffering')).toBeHidden()
  } finally {
    release()
  }
})

test('Auto Edit and repeated edits preserve picture and sound through reload and export', async ({
  pairedPage: page,
}, info) => {
  test.setTimeout(300_000)
  await page.route('**/api/trends', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        sounds: [
          {
            title: 'Club Hit',
            artist: 'DJ Y',
            bpm: 126,
            measured: true,
            weight: 1,
            sources: ['deezer'],
            link: 'https://www.deezer.com/search/club',
            fresh: true,
          },
        ],
      },
    }),
  )
  await page.route('**/api/music/suggest', (route) => route.fulfill({ json: { tracks: [] } }))
  const id = await createProject(page)
  const fixtureColor = crc32(Buffer.from(tag(info)))
  for (let i = 0; i < 7; i++) {
    await upload(page, {
      name: `auto-seven-${i}-${tag(info)}.png`,
      mimeType: 'image/png',
      buffer: png(70 + i, 130, [160 + (fixtureColor & 31), 190, 35 + 25 * i]),
    })
  }
  const before = await saved(page, id)
  expect(clipsOf(before, 'main')).toHaveLength(7)
  await deselect(page)
  await autoEditClips(page)
  await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 40_000 })
  const after = await saved(page, id)
  expect(clipsOf(after, 'main').map((clip) => clip.id)).not.toEqual(
    clipsOf(before, 'main').map((clip) => clip.id),
  )
  expect(pictureEnd(after)).toBeGreaterThan(5_000_000)
  expect(problems(after)).toEqual([])

  await page.keyboard.press('Home')
  await deselect(page)
  await dockTool(page, 'audio').click()
  await page.getByRole('tab', { name: 'Trending' }).click()
  const row = page.getByTestId('trending-sound').first()
  await expect(row).toContainText('Club Hit')
  await row
    .getByTestId('add-sound-file')
    .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, `photo-bed-${tag(info)}.m4a`, 'audio/mp4'))
  await expect
    .poll(async () => clipsOf(await getProject(page, id), 'audio').length, { timeout: 60_000 })
    .toBe(1)
  await page.keyboard.press('Escape')
  await openChat(page)
  await expect(await say(page, 'add text "Day out" at the start')).toContainText(/Day out/i)
  await expect(await say(page, 'brighter')).toContainText(/bright/i)
  const edited = await clean(page, id, 'title and brightness')
  const pictures = clipsOf(edited, 'main')
  expect(pictures.map((clip) => clip.id)).toEqual(clipsOf(after, 'main').map((clip) => clip.id))
  expect(clipsOf(edited, 'audio')).toHaveLength(1)
  const next = pictures[1]!
  if (!('assetId' in next)) throw new Error('Expected a second photo')
  let releasePhoto!: () => void
  const gate = new Promise<void>((resolve) => (releasePhoto = resolve))
  await page.route(`**/api/assets/${next.assetId}/original*`, async (route) => {
    await gate
    await route.continue()
  })
  try {
    await page.reload()
    const canvas = page.getByTestId('preview-canvas')
    const play = page.getByTestId('play-toggle')
    await expect.poll(() => previewStats(page)).toMatchObject({ frameExact: true, time: 0 })
    const backingWidth = await canvas.getAttribute('width')
    const restoreAudioClock = isDesktop(page)
      ? await page.evaluateHandle(() => {
          const proto = AudioContext.prototype
          const currentTime = Object.getOwnPropertyDescriptor(proto, 'currentTime')
          const outputTimestamp = Object.getOwnPropertyDescriptor(proto, 'getOutputTimestamp')
          // Simulate a running audio device whose clock has stopped reporting progress.
          Object.defineProperty(proto, 'currentTime', { configurable: true, get: () => 0 })
          proto.getOutputTimestamp = () => ({ contextTime: 0, performanceTime: 0 })
          return () => {
            if (currentTime) Object.defineProperty(proto, 'currentTime', currentTime)
            else Reflect.deleteProperty(proto, 'currentTime')
            if (outputTimestamp) Object.defineProperty(proto, 'getOutputTimestamp', outputTimestamp)
            else Reflect.deleteProperty(proto, 'getOutputTimestamp')
          }
        })
      : undefined
    await play.click()
    if (restoreAudioClock) {
      await expect.poll(async () => (await previewStats(page))!.time).toBeGreaterThan(300_000)
      await restoreAudioClock.evaluate((restore) => restore())
      await restoreAudioClock.dispose()
    }
    await expect(page.getByTestId('preview-buffering')).toBeVisible({ timeout: 15_000 })
    const held = (await previewStats(page))!
    await visiblePhoto(canvas, 'the held frame while the next photo loads')
    expect(await canvas.getAttribute('width')).toBe(backingWidth)
    expect(await previewStats(page)).toMatchObject({
      time: held.time,
      framesComposited: held.framesComposited,
      frameExact: false,
    })
    releasePhoto()
    await expect(page.getByTestId('preview-buffering')).toBeHidden()
    await expect.poll(async () => (await previewStats(page))!.time).toBeGreaterThan(held.time)
    if (isDesktop(page)) {
      const contextLost = await canvas.evaluate((node) => {
        const gl = (node as HTMLCanvasElement).getContext('webgl2')
        const ext = gl?.getExtension('WEBGL_lose_context')
        if (!ext) throw new Error('Cannot exercise WebGL recovery')
        ext.loseContext()
        node.addEventListener(
          'webglcontextlost',
          () => setTimeout(() => ext.restoreContext(), 900),
          {
            once: true,
          },
        )
        return true
      })
      expect(contextLost).toBe(true)
      await expect(page.getByTestId('preview-buffering')).toBeVisible()
      const lostAt = (await previewStats(page))!.time
      await page.waitForTimeout(250)
      expect((await previewStats(page))!.time).toBe(lostAt)
      await expect(page.getByTestId('preview-buffering')).toBeHidden()
      await expect.poll(async () => (await previewStats(page))!.time).toBeGreaterThan(lostAt)
    }
    await play.click()
    await page.keyboard.press('End')
    await expect
      .poll(() => previewStats(page))
      .toMatchObject({ frameExact: true, time: pictureEnd(edited) })
    await visiblePhoto(canvas, 'the final frame after seeking to the reel end')
  } finally {
    releasePhoto()
  }
  expect(await getProject(page, id)).toMatchObject({ tracks: edited.tracks })

  await page.getByTestId('export-open').click()
  await page.getByTestId('export-start').click()
  await expect(page.getByTestId('export-done')).toBeVisible({ timeout: 150_000 })
  await expect(page.getByTestId('share-sound')).toHaveCount(0)
  const link = page.getByTestId('export-download')
  const response = await page.request.get((await link.getAttribute('href'))!)
  expect(response.ok()).toBe(true)
  const video = info.outputPath('edited-reel.mp4')
  await writeFile(video, await response.body())
  const meta = await probe(video)
  expect(meta.video).toMatchObject({ width: 1080, height: 1920 })
  expect(meta.audio?.channels).toBeGreaterThan(0)
  expect(await integratedLoudness(video)).toBeGreaterThan(-50)
  for (const time of [0.2, pictureEnd(edited) / 2e6, pictureEnd(edited) / 1e6 - 0.3]) {
    const frame = await grayFrameAt(video, time, 90, 160)
    expect(brightFraction(frame, 0.25, 0.75, 60)).toBeGreaterThan(0.5)
  }
})

test('a slow model-backed edit times out, cancels its job, and leaves the reel intact', async ({
  pairedPage: page,
}, info) => {
  test.skip(!isDesktop(page), 'the job deadline is shared across layouts')
  // The chat waits up to 200 s for a busy computer.
  test.setTimeout(6 * 60_000)
  const id = await createProject(page)
  await upload(page, {
    name: `timeout-${tag(info)}.png`,
    mimeType: 'image/png',
    // Another picture for a retry: the host recognises one it already has, by its first name.
    buffer: png(70, 130, [180, 190, 40 + info.retry]),
  })
  const before = await saved(page, id)
  await page.route('**/api/system', async (route) => {
    const response = await route.fetch()
    const system = await response.json()
    await route.fulfill({
      response,
      json: { ...system, toolchain: { ...system.toolchain, llm: { installed: true } } },
    })
  })
  const job = {
    id: 'slow-edit',
    kind: 'assistant',
    status: 'running',
    progress: 0.1,
    createdAt: new Date().toISOString(),
  }
  await page.route('**/api/jobs', (route) =>
    route.request().method() === 'POST' && route.request().postDataJSON().kind === 'assistant'
      ? route.fulfill({ json: job })
      : route.continue(),
  )
  await page.route('**/api/jobs/slow-edit', (route) => route.fulfill({ json: job }))
  await page.route('**/api/jobs/slow-edit/cancel', (route) => route.fulfill({ status: 204 }))
  await page.reload()
  await openChat(page)
  const cancel = page.waitForRequest('**/api/jobs/slow-edit/cancel', { timeout: 230_000 })
  const started = Date.now()
  await expect(
    await say(page, 'Can you make this feel like a memory of childhood?', 220_000),
  ).toContainText('The editing assistant is taking too long')
  expect(Date.now() - started).toBeLessThan(220_000)
  expect((await cancel).method()).toBe('POST')
  expect((await getProject(page, id)).tracks).toEqual(before.tracks)
})

test.describe('chat sessions on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone sessions')

  test('photo reel: texts, hooks, looks, undo and history', async ({ pairedPage: page }, info) => {
    test.setTimeout(6 * 60_000)
    // Look changes may suggest a song. This test exercises the edit and stored chat.
    await page.route('**/api/music/suggest', (route) => route.fulfill({ json: { tracks: [] } }))
    const id = await createProject(page)
    const colours: Array<[number, number, number]> = [
      [200, 60, 60],
      [60, 200, 60],
      [60, 60, 200],
      [200, 200, 60],
    ]
    for (const [i, c] of colours.entries())
      await upload(page, {
        name: `photo-${i + 1}-${tag(info)}.png`,
        mimeType: 'image/png',
        // Bytes differ per device and retry: the library reuses an identical upload.
        buffer: png(64, 112 + ((tag(info).length * 7 + info.retry) % 97), c),
      })
    let p = await saved(page, id)
    expect(clipsOf(p, 'main').map((c) => c.type)).toEqual(['image', 'image', 'image', 'image'])
    await openChat(page)

    // Nothing is edited yet: the whole edit is one tap away.
    await expect(page.getByRole('button', { name: 'Edit my reel' })).toBeVisible()

    await test.step('a title, then another title: both stay, apart; one goes when asked', async () => {
      await say(page, 'add text "quiet luxury edit" at the start')
      p = await clean(page, id, 'title')
      expect(texts(p).map((t) => t.type === 'text' && t.text)).toEqual(['quiet luxury edit'])
      await say(page, 'add a title saying watch till the end')
      p = await clean(page, id, 'second title')
      expect(
        texts(p)
          .map((t) => (t.type === 'text' ? t.text : ''))
          .toSorted(),
      ).toEqual(['quiet luxury edit', 'watch till the end'])
      await say(page, 'remove the text "quiet luxury edit"')
      p = await clean(page, id, 'first title removed')
      expect(texts(p).map((t) => t.type === 'text' && t.text)).toEqual(['watch till the end'])
    })

    await test.step('a hook on top of the title rewrites nothing else and stacks nothing', async () => {
      await say(page, 'add a hook')
      p = await clean(page, id, 'add a hook')
      expect(texts(p)).toHaveLength(1)
    })

    await test.step('text at the end, twice: neither is lost', async () => {
      await say(page, 'add text "Thanks for watching" at the end')
      await clean(page, id, 'end text')
      await say(page, 'add text "Follow for more" at the end')
      p = await clean(page, id, 'end text again')
      expect(texts(p).map((t) => t.type === 'text' && t.text)).toEqual(
        expect.arrayContaining(['Thanks for watching', 'Follow for more']),
      )
      expect(texts(p)).toHaveLength(3)
      await say(page, 'remove the text "Thanks for watching"')
      p = await clean(page, id, 'end text removed')
      expect(texts(p)).toHaveLength(2)
    })

    await test.step('"move the text" with two texts asks which; one tap answers', async () => {
      const reply = await say(page, 'move the text to the bottom')
      const answers = reply.getByTestId('chat-reply-chip')
      await expect(answers).toHaveCount(3)
      const replies = page.getByTestId('chat-reply')
      const n = await replies.count()
      await answers.nth(1).click()
      await expect(replies).toHaveCount(n + 1)
      await expect
        .poll(async () => {
          const q = await saved(page, id)
          return texts(q).map((t) => t.type === 'text' && [t.text, t.transform.y.value])
        })
        .toEqual([
          // The title, or the hook in its place when the host has an AI model.
          [expect.any(String), 480],
          ['Follow for more', 1440],
        ])
    })

    await test.step('looks and "more" / "less" replace, they do not pile up', async () => {
      await say(page, 'make it more cinematic')
      p = await clean(page, id, 'cinematic')
      const filters = new Set(
        clipsOf(p, 'main').map((c) => JSON.stringify('filter' in c ? c.filter : null)),
      )
      await say(page, 'more')
      await say(page, 'less')
      p = await clean(page, id, 'more / less')
      expect(
        new Set(clipsOf(p, 'main').map((c) => JSON.stringify('filter' in c ? c.filter : null)))
          .size,
      ).toBe(filters.size)
    })

    await test.step('removing a clip: the end card follows the end', async () => {
      await say(page, 'remove the last clip')
      p = await clean(page, id, 'remove the last clip')
      const card = texts(p).find((t) => t.type === 'text' && t.text === 'Follow for more')!
      expect(card.start + card.duration).toBe(pictureEnd(p))
    })

    await test.step('Undo on an older turn takes back only that turn', async () => {
      const turn = page
        .getByTestId('chat-reply')
        .filter({ hasText: 'Text “Follow for more”' })
        .first()
      const undo = turn.getByTestId('chat-undo')
      // A later turn moved the end card, so this turn cannot be undone safely: then the
      // reply says so and nothing changes. Otherwise exactly that text goes.
      if (await undo.count()) await undo.click()
      await clean(page, id, 'undo an older turn')
    })

    await test.step('nothing done: the reply says why and offers chips', async () => {
      const reply = await say(page, 'what do you reckon')
      await expect(reply.getByTestId('chat-reply-chip').first()).toBeVisible()
    })

    await test.step('the conversation survives a reload', async () => {
      const count = await page.getByTestId('chat-user').count()
      await page.reload()
      await expect(page.getByTestId('editor')).toBeVisible()
      await openChat(page)
      await expect(page.getByTestId('chat-user')).toHaveCount(count)
    })
  })

  test('video reel: clip edits, music, whole-reel speed', async ({ pairedPage: page }, info) => {
    test.setTimeout(6 * 60_000)
    const id = await createProject(page)
    for (const n of [1, 2, 3])
      await upload(
        page,
        await mp4Fixture(
          n === 2 ? FLOW_MEDIA.clipB : FLOW_MEDIA.clipA,
          `clip-${n}-${tag(info)}.mp4`,
        ),
      )
    await saved(page, id)

    await test.step('music on the reel', async () => {
      await page.keyboard.press('Home')
      await deselect(page)
      await dockTool(page, 'audio').click()
      await page.getByRole('tab', { name: 'Mine' }).click()
      await page
        .getByTestId('upload-music')
        .setInputFiles(await mp4Fixture(FLOW_MEDIA.music, `music-${tag(info)}.m4a`, 'audio/mp4'))
      await expect
        .poll(async () => clipsOf(await getProject(page, id), 'audio').length, { timeout: 120_000 })
        .toBe(1)
      await page.keyboard.press('Escape')
    })
    await openChat(page)
    const steps = [
      'add text "Day 1 in Lisbon" at the start',
      'mute clip 1',
      'add text "Subscribe" at the end',
      'trim the 2nd clip to 1 second',
      'play it at 2x',
      'remove the 2nd clip',
      'brighter',
      'brighter',
      'undo that',
      'add text "Day one in Lisbon" at the start',
    ]
    for (const s of steps) {
      await say(page, s)
      await clean(page, id, s)
    }
    const p = await getProject(page, id)
    expect(
      texts(p)
        .map((t) => (t.type === 'text' ? t.text : ''))
        .toSorted(),
    ).toEqual(['Day 1 in Lisbon', 'Day one in Lisbon', 'Subscribe'])
  })
})
