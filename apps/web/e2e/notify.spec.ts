/**
 * The phone put away, and "Your reel is ready" on it: the real host, a stand-in for the push
 * service of the browser's maker, and the app's real service worker. Only the way over Apple's
 * or Google's servers is not in here.
 */
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { Page } from '@playwright/test'
import { BASE_URL, PUSH_PORT, softwareGl } from './env.ts'
import { expect, test } from './fixtures.ts'
import { photos } from './photos.ts'

// `ignoreHTTPSErrors` does not cover service workers, and the small headless browser refuses
// notifications: the whole Chromium, told to trust the certificate.
test.use({
  launchOptions: async ({ browserName }, use) => {
    const args = [...(softwareGl.launchOptions?.args ?? []), '--ignore-certificate-errors']
    await use(browserName === 'chromium' ? { channel: 'chromium', args } : {})
  },
})
test.beforeEach(({ page }, info) =>
  test.skip(!page || info.project.name !== 'Pixel 9', 'one Chromium phone'),
)
test.setTimeout(300_000)

const raw = (s: string) => Buffer.from(s, 'base64url')
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac('sha256', key).update(data).digest()

/** A phone's keys, and what RFC 8291 has it do with a message. */
const phone = () => {
  const ecdh = createECDH('prime256v1')
  const p256dh = ecdh.generateKeys('base64url')
  const auth = randomBytes(16)
  const open = (body: Buffer): string => {
    const [salt, theirs] = [body.subarray(0, 16), body.subarray(21, 86)]
    const sealed = body.subarray(86)
    const info = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      raw(p256dh),
      theirs,
      Buffer.from([1]),
    ])
    const prk = hmac(salt, hmac(hmac(auth, ecdh.computeSecret(theirs)), info))
    const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16)
    const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12)
    const d = createDecipheriv('aes-128-gcm', key, nonce)
    d.setAuthTag(sealed.subarray(-16))
    return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()])
      .subarray(0, -1)
      .toString()
  }
  return { p256dh, auth: auth.toString('base64url'), open }
}

/** Only what is for this phone: the server also tries those of other tests again. */
const pushService = async () => {
  const path = `/${randomBytes(8).toString('hex')}`
  const got: { headers: IncomingHttpHeaders; body: Buffer }[] = []
  const server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      if (req.url === path) got.push({ headers: req.headers, body: Buffer.concat(parts) })
      res.writeHead(201).end()
    })
  })
  await new Promise<void>((r) => server.listen(PUSH_PORT, '127.0.0.1', r))
  const url = `http://127.0.0.1:${PUSH_PORT}${path}`
  return { got, url, close: () => new Promise((r) => server.close(r)) }
}

/** The browser would ask its maker's service for an address; here it is the stand-in's. */
const subscribesHere = (page: Page, keys: { p256dh: string; auth: string }, endpoint: string) =>
  page.addInitScript(
    ([k, url]) => {
      let sub: object | null = null
      PushManager.prototype.getSubscription = () => Promise.resolve(sub as PushSubscription | null)
      PushManager.prototype.subscribe = (o) => {
        sub = {
          options: { applicationServerKey: (o!.applicationServerKey as Uint8Array).slice().buffer },
          toJSON: () => ({ endpoint: url, keys: k }),
          unsubscribe: () => Promise.resolve(true),
        }
        return Promise.resolve(sub as PushSubscription)
      }
    },
    [keys, endpoint] as const,
  )

/** What the push service would hand to the phone, given to the app's own worker. */
const deliver = async (page: Page, text: string) => {
  const cdp = await page.context().newCDPSession(page)
  const registered = new Promise<string>((resolve) =>
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const r = registrations.find((x) => x.scopeURL.startsWith(BASE_URL) && !x.isDeleted)
      if (r) resolve(r.registrationId)
    }),
  )
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: BASE_URL,
    registrationId: await registered,
    data: text,
  })
}

const tapOn = async (page: Page) => {
  const worker = page
    .context()
    .serviceWorkers()
    .find((w) => w.url().startsWith(BASE_URL))!
  await worker.evaluate(async () => {
    const sw = globalThis as unknown as {
      registration: ServiceWorkerRegistration
      dispatchEvent(e: Event): boolean
      NotificationEvent: new (type: string, o: { notification: Notification }) => Event
    }
    const [notification] = await sw.registration.getNotifications()
    sw.dispatchEvent(new sw.NotificationEvent('notificationclick', { notification: notification! }))
  })
}

test('the app closed, the reel finished: the phone says so, and a tap opens it', async ({
  pairedPage: page,
  context,
}) => {
  const service = await pushService()
  const keys = phone()
  try {
    await context.grantPermissions(['notifications'], { origin: BASE_URL })
    await subscribesHere(page, { p256dh: keys.p256dh, auth: keys.auth }, service.url)
    await page.goto('/')
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 5, 'notify'))
    await page.getByRole('radio', { name: '5 s', exact: true }).click()
    await page.getByTestId('autoedit-start').click()
    await page.getByRole('button', { name: 'Notify me when it is ready' }).click()
    await expect(page.getByText('You will be notified')).toBeVisible()
    if (process.env.RF_SHOTS) await page.screenshot({ path: `${process.env.RF_SHOTS}/notify.png` })
    await expect(page.getByText('You can close the app')).toBeVisible({ timeout: 60_000 })
    const id = /\/p\/([^/?#]+)/.exec(page.url())![1]!
    // Put away. (The tab stays, with nothing of the app in it: the context has to live on.)
    await page.goto('about:blank')

    await expect.poll(() => service.got.length, { timeout: 200_000 }).toBe(1)
    const { headers, body } = service.got[0]!
    expect(headers).toMatchObject({ 'content-encoding': 'aes128gcm', urgency: 'high' })
    expect(headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/)
    const text = keys.open(body)
    const reel = (await (await context.request.get(`/api/projects/${id}`)).json()) as {
      name: string
    }
    expect(JSON.parse(text)).toEqual({
      web_push: 8030,
      notification: {
        title: 'Your reel is ready',
        body: reel.name,
        tag: id,
        navigate: `${BASE_URL}/p/${id}`,
      },
    })
    const state = await (await context.request.get(`/api/projects/${id}/make`)).json()
    expect(state).toMatchObject({ state: 'ready' })

    const away = await context.newPage()
    await away.goto('/connection')
    await deliver(away, text)
    const shown = () =>
      away.evaluate(async () =>
        (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [
          n.title,
          n.body,
        ]),
      )
    await expect.poll(shown).toEqual([['Your reel is ready', reel.name]])

    await tapOn(away)
    await expect(away).toHaveURL(`${BASE_URL}/p/${id}`)
    await expect(away.getByTestId('editor')).toBeVisible()
    await expect(away.getByTestId('play-toggle').first()).toBeEnabled()
    expect(await shown()).toEqual([])
  } finally {
    await service.close()
  }
})

/** The host still at it, for as long as the test needs: a quick one is done before the tap. */
const stillMaking = async (page: Page, id: string) => {
  let making = true
  await page.route(`**/api/projects/${id}/make`, async (route) => {
    const res = await route.fetch()
    const said = making ? { state: 'working', message: 'Looking at your clips', eta: 20 } : {}
    await route.fulfill({ response: res, json: { ...(await res.json()), ...said } })
  })
  await page.routeWebSocket(/\/api\/events/, (ws) => {
    const host = ws.connectToServer()
    host.onMessage((m) => {
      if (!making || !m.toString().includes('"type":"reel"')) ws.send(m)
    })
  })
  return () => void (making = false)
}

test('a tap that opens a reel still being made shows how far it is, then the reel', async ({
  pairedPage: page,
  context,
}) => {
  await context.grantPermissions(['notifications'], { origin: BASE_URL })
  await page.goto('/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.getByTestId('auto-edit').click()
  await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 8, 'tapped-early'))
  await page.getByRole('radio', { name: '5 s', exact: true }).click()
  await page.getByTestId('autoedit-start').click()
  await expect(page.getByText('You can close the app')).toBeVisible({ timeout: 60_000 })
  const url = page.url()
  const id = /\/p\/([^/?#]+)/.exec(url)![1]!
  const done = await stillMaking(page, id)
  await page.goto('/connection')
  await deliver(
    page,
    JSON.stringify({ web_push: 8030, notification: { title: 'Reel', tag: id, navigate: url } }),
  )
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await (await navigator.serviceWorker.ready).getNotifications()).length,
      ),
    )
    .toBe(1)
  await tapOn(page)
  await expect(page).toHaveURL(url)
  await expect(page.getByTestId('preview-working')).toBeVisible()
  await expect(page.getByTestId('play-toggle').first()).toBeDisabled()
  if (process.env.RF_SHOTS)
    await page.screenshot({ path: `${process.env.RF_SHOTS}/tapped-early.png` })
  const state = async () =>
    ((await (await context.request.get(`/api/projects/${id}/make`)).json()) as { state: string })
      .state
  await expect.poll(state, { timeout: 200_000 }).toBe('ready')
  await expect(page.getByTestId('preview-working')).toBeVisible()
  done()
  await expect(page.getByTestId('preview-working')).toBeHidden({ timeout: 30_000 })
  await expect(page.getByTestId('play-toggle').first()).toBeEnabled()
})

test('the reel on the screen is not announced; the switch in Settings turns it off', async ({
  pairedPage: page,
  context,
}) => {
  const service = await pushService()
  const keys = phone()
  try {
    await context.grantPermissions(['notifications'], { origin: BASE_URL })
    await subscribesHere(page, { p256dh: keys.p256dh, auth: keys.auth }, service.url)
    await page.goto('/settings')
    const toggle = page.getByRole('switch', { name: 'Notifications' })
    await toggle.scrollIntoViewIfNeeded()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await page.getByRole('button', { name: 'Send one' }).click()
    await expect.poll(() => service.got.length).toBe(1)
    expect(keys.open(service.got[0]!.body)).toContain('Notifications are on')
    if (process.env.RF_SHOTS)
      await page.screenshot({ path: `${process.env.RF_SHOTS}/settings.png` })

    await page.goto('/')
    await page.getByTestId('auto-edit').click()
    await page.getByTestId('autoedit-clips').setInputFiles(await photos(page, 3, 'watched'))
    await page.getByRole('radio', { name: '5 s', exact: true }).click()
    await page.getByTestId('autoedit-start').click()
    await expect(page.getByTestId('autoedit-result')).toBeVisible({ timeout: 200_000 })
    // Longer than the host waits for an answer.
    await page.waitForTimeout(4_000)
    expect(service.got).toHaveLength(1)

    await page.goto('/settings')
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    const on = async () =>
      ((await (await context.request.get('/api/push')).json()) as { on: boolean }).on
    await expect.poll(on).toBe(false)
  } finally {
    await service.close()
  }
})
