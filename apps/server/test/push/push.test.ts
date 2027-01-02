/** Notifications: what leaves the host, for whom, and what a push service answers to it. */
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  randomBytes,
  verify,
} from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Job, ReelStatus, ServerEvent } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isPushService, pushKeys, PushService } from '../../src/push/service.ts'
import { createPushKeys, encrypt, MAX_PLAIN, Vapid } from '../../src/push/webpush.ts'
import { log, tempData } from '../helpers.ts'
import { makeApp, type Harness } from '../http/harness.ts'

const raw = (s: string) => Buffer.from(s, 'base64url')
const hmac = (key: Uint8Array, data: Uint8Array) => createHmac('sha256', key).update(data).digest()

/** A browser: what it subscribes with, and how it reads what arrives. */
const browser = () => {
  const ecdh = createECDH('prime256v1')
  const p256dh = ecdh.generateKeys('base64url')
  const auth = randomBytes(16)
  const read = (body: Buffer): unknown => {
    const salt = body.subarray(0, 16)
    const ours = body.subarray(21, 21 + body[20]!)
    const sealed = body.subarray(21 + body[20]!)
    const info = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      raw(p256dh),
      ours,
      Buffer.from([1]),
    ])
    const prk = hmac(salt, hmac(hmac(auth, ecdh.computeSecret(ours)), info))
    const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16)
    const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12)
    const d = createDecipheriv('aes-128-gcm', key, nonce)
    d.setAuthTag(sealed.subarray(-16))
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()])
    expect(plain.at(-1)).toBe(2)
    return JSON.parse(plain.subarray(0, -1).toString())
  }
  return { p256dh, auth: auth.toString('base64url'), read }
}

describe('the standards', () => {
  it('encrypts the example of RFC 8291 to the letter', () => {
    const body = encrypt(
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      { privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', salt: 'DGv6ra1nlYgDCS1FRnbzlw' },
    )
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })

  it('never seals twice alike, and refuses more than a push service takes', () => {
    const b = browser()
    const a = [1, 2].map(() => encrypt(Buffer.from('{"a":1}'), b))
    expect(a[0]!.equals(a[1]!)).toBe(false)
    expect(a.map((x) => b.read(x))).toEqual([{ a: 1 }, { a: 1 }])
    expect(encrypt(Buffer.alloc(MAX_PLAIN), b)).toHaveLength(4096)
    expect(() => encrypt(Buffer.alloc(MAX_PLAIN + 1), b)).toThrow('too long')
  })

  it('signs for the origin of the service, for less than a day, once an hour at most', () => {
    const keys = createPushKeys()
    const vapid = new Vapid(keys, 'https://example.com')
    const now = Date.UTC(2026, 0, 1)
    const header = vapid.header('https://web.push.apple.com/abc/def', now)
    const [, head, claims, signature, k] =
      /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!
    expect(JSON.parse(raw(head!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(raw(claims!).toString())).toEqual({
      aud: 'https://web.push.apple.com',
      exp: now / 1000 + 12 * 3600,
      sub: 'https://example.com',
    })
    expect(k).toBe(keys.publicKey)
    const point = raw(k!)
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key, dsaEncoding: 'ieee-p1363' },
        raw(signature!),
      ),
    ).toBe(true)
    expect(vapid.header('https://web.push.apple.com/other', now + 3600e3)).toBe(header)
    expect(vapid.header('https://web.push.apple.com/abc', now + 11.5 * 3600e3)).not.toBe(header)
  })

  it('sends to push services only', () => {
    expect(
      [
        'https://web.push.apple.com/QGx',
        'https://fcm.googleapis.com/fcm/send/x',
        'https://updates.push.services.mozilla.com/wpush/v2/x',
        'https://wns2-par02p.notify.windows.com/w/?token=x',
      ].filter((e) => !isPushService(e)),
    ).toEqual([])
    expect(
      [
        'http://web.push.apple.com/x',
        'https://web.push.apple.com:8443/x',
        'https://127.0.0.1/x',
        'https://localhost/x',
        'https://evilgoogleapis.com/x',
        'https://web.push.apple.com.example.org/x',
        'nonsense',
      ].filter(isPushService),
    ).toEqual([])
  })

  it('keeps its key pair', async () => {
    const { paths, cleanup } = await tempData()
    const dir = path.join(paths.root, 'push')
    const keys = await pushKeys(dir)
    expect(await pushKeys(dir)).toEqual(keys)
    expect(await readdir(dir)).toEqual(['vapid.json'])
    const { mode } = await stat(path.join(dir, 'vapid.json'))
    // (Windows has no such bits.)
    expect(process.platform === 'win32' || (mode & 0o777) === 0o600).toBe(true)
    await cleanup()
  })
})

describe('the host', () => {
  const phone = browser()
  const endpoint = 'https://web.push.apple.com/one'
  const answers: number[] = []
  const sent =
    vi.fn<(url: string, init: RequestInit & { headers: Record<string, string> }) => void>()
  let h: Harness
  let push: PushService
  let open: () => PushService
  let reel: Pick<ReelStatus, 'run' | 'state'> | undefined
  let projectId: string
  let clean: () => Promise<void>

  const subscribe = (o: object = {}, headers = h.headers) =>
    h.app.inject({
      method: 'POST',
      url: '/api/push',
      headers,
      payload: {
        endpoint,
        keys: { p256dh: phone.p256dh, auth: phone.auth },
        origin: 'https://studio.example:8443',
        ...o,
      },
    })
  const message = (i = 0) => phone.read(Buffer.from(sent.mock.calls[i]![1].body as Uint8Array))
  const job = (o: Partial<Job>): ServerEvent => ({
    type: 'job',
    job: { id: 'j1', kind: 'export', status: 'done', projectId, ...o } as Job,
  })

  beforeEach(async () => {
    sent.mockReset()
    reel = { run: 'first', state: 'ready' }
    answers.length = 0
    const { paths, cleanup } = await tempData()
    let store: Harness['store'] | undefined
    open = () =>
      new PushService(
        {
          dir: paths.root,
          store: {
            getSetting: (k) => store!.getSetting(k),
            setSetting: (k, v) => store!.setSetting(k, v),
            getProject: (id) => store!.getProject(id),
          },
          log,
          reelStatus: () => reel,
          retryMs: [5],
          fetch: ((url: string, init: never) => {
            sent(url, init)
            const status = answers.shift() ?? 201
            return status
              ? Promise.resolve(new Response(null, { status }))
              : Promise.reject(new TypeError('fetch failed'))
          }) as typeof fetch,
        },
        createPushKeys(),
      )
    push = open()
    h = await makeApp({ data: paths, deps: { push } })
    ;({ store } = h)
    const made = await h.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: h.headers,
      payload: { name: 'Summer' },
    })
    projectId = made.json<{ id: string }>().id
    const app = h
    clean = async () => {
      push.stop()
      await app.cleanup()
      await cleanup()
    }
  })
  afterEach(() => clean())

  it('tells the phone, and says no more than the name of the reel', async () => {
    expect((await h.app.inject({ url: '/api/push', headers: h.headers })).json()).toEqual({
      key: push.publicKey,
      on: false,
    })
    expect((await subscribe()).statusCode).toBe(204)
    expect((await h.app.inject({ url: '/api/push', headers: h.headers })).json()).toMatchObject({
      on: true,
    })
    await push.notify('reel-ready', projectId)
    expect(sent).toHaveBeenCalledTimes(1)
    const [url, init] = sent.mock.calls[0]!
    const { headers, body } = init
    expect([url, init.method]).toEqual([endpoint, 'POST'])
    expect(headers).toMatchObject({
      'content-encoding': 'aes128gcm',
      ttl: '86400',
      urgency: 'high',
    })
    expect(headers.topic).toMatch(/^[\w-]{1,32}$/)
    expect(
      JSON.stringify(headers) + Buffer.from(body as Uint8Array).toString('latin1'),
    ).not.toMatch(/Summer|studio/)
    expect(message()).toEqual({
      web_push: 8030,
      notification: {
        title: 'Your reel is ready',
        body: 'Summer',
        tag: projectId,
        navigate: `https://studio.example:8443/p/${projectId}`,
      },
    })
  })

  it('a device that shows the reel is not told, one that sleeps is', async () => {
    await subscribe()
    let showing = projectId
    const ws = await h.app.injectWS('/api/events', { headers: h.headers })
    ws.on('message', (d: Buffer) => {
      const e = JSON.parse(d.toString()) as ServerEvent
      if (e.type === 'ask' && e.projectId === showing)
        ws.send(JSON.stringify({ type: 'showing', projectId: showing }))
    })
    await push.notify('reel-ready', projectId)
    expect(sent).not.toHaveBeenCalled()
    showing = 'another'
    await push.notify('reel-ready', projectId)
    expect(sent).toHaveBeenCalledTimes(1)
    ws.terminate()
  }, 15_000)

  it('the log says what became of each, and nothing about the person', async () => {
    const info = vi.spyOn(log, 'info')
    const said = () => info.mock.calls.map((c) => String(c[1])).filter((t) => t.startsWith('notif'))
    try {
      await push.notify('reel-ready', projectId)
      await subscribe()
      push.watching = () => Promise.resolve(true)
      await push.notify('reel-ready', projectId)
      push.watching = () => Promise.resolve(false)
      answers.push(503)
      await push.notify('reel-ready', projectId)
      await vi.waitFor(() => expect(said()).toHaveLength(4))
      answers.push(410)
      await push.notify('reel-ready', projectId)
      expect(said()).toEqual([
        'notification for nobody: no device asked for any',
        'notification held back: the reel is open on that device',
        'notification is tried again in 1 s',
        'notification handed to the push service',
        'notification not sent: the device no longer takes any',
      ])
      const all = JSON.stringify(info.mock.calls.filter((c) => String(c[1]).startsWith('notif')))
      for (const secret of ['Summer', 'studio.example', endpoint, h.deviceId])
        expect(all).not.toContain(secret)
    } finally {
      info.mockRestore()
    }
  })

  it('a subscription that is gone is forgotten; a service in trouble is asked again', async () => {
    await subscribe()
    reel = { run: 'first', state: 'failed' }
    answers.push(503, 0)
    await push.notify('reel-failed', projectId)
    await vi.waitFor(() => expect(h.store.getSetting('push.due')).toEqual([]))
    expect(sent).toHaveBeenCalledTimes(2)
    expect(push.has(h.deviceId)).toBe(true)
    answers.length = 0
    answers.push(410)
    await push.notify('reel-failed', projectId)
    expect(push.has(h.deviceId)).toBe(false)
    await push.notify('reel-failed', projectId)
    expect(sent).toHaveBeenCalledTimes(3)
  })

  it('a device that opened the reel during a network outage skips the retry', async () => {
    await subscribe()
    answers.push(503)
    push.watching = vi.fn<PushService['watching']>(async () => sent.mock.calls.length > 0)
    await push.notify('reel-ready', projectId)
    await vi.waitFor(() => expect(h.store.getSetting('push.due')).toEqual([]))
    expect(sent).toHaveBeenCalledTimes(1)
    expect(push.watching).toHaveBeenCalledTimes(2)
  })

  it('turning notifications off discards pending deliveries even if enabled again', async () => {
    await subscribe()
    answers.push(503)
    await push.notify('reel-ready', projectId)
    push.stop()
    push.unsubscribe(h.deviceId)
    await subscribe()
    push = open()
    await push.resume()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(h.store.getSetting('push.due')).toEqual([])
  })

  it('a sleeping host skips a message that expired while waiting for a reply', async () => {
    await subscribe()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      push.watching = async () => {
        clock.mockReturnValue(Date.now() + (sent.mock.calls.length ? 86_400_000 : 86_385_000))
        return false
      }
      await push.notify('reel-ready', projectId)
      expect(sent.mock.calls[0]?.[1].headers.ttl).toBe('15')
      await push.notify('reel-ready', projectId)
      expect(sent).toHaveBeenCalledTimes(1)
      expect(h.store.getSetting('push.due')).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })

  it('drops recovered messages about a previous edit, even when both edits are ready', async () => {
    await subscribe()
    answers.push(503)
    await push.notify('reel-ready', projectId)
    push.stop()
    reel = { run: 'second', state: 'ready' }
    push = open()
    await push.resume()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(h.store.getSetting('push.due')).toEqual([])
  })

  it('rechecks the state after the device replies, before handing over the message', async () => {
    await subscribe()
    push.watching = async () => {
      reel = { run: 'first', state: 'working' }
      return false
    }
    await push.notify('reel-ready', projectId)
    expect(sent).not.toHaveBeenCalled()
    expect(h.store.getSetting('push.due')).toEqual([])
  })

  it('a restart does not swallow what was not handed over, and repeats nothing', async () => {
    await subscribe()
    // Closed while the network is out; while it asks who is looking; and with nothing left.
    answers.push(0)
    reel = { run: 'first', state: 'waiting' }
    await push.notify('reel-waiting', projectId)
    push.stop()
    reel = { run: 'first', state: 'ready' }
    push = open()
    push.watching = () => new Promise(() => undefined)
    void push.notify('reel-ready', projectId)
    push.stop()
    expect(sent).toHaveBeenCalledTimes(1)
    push = open()
    await push.resume()
    expect(sent).toHaveBeenCalledTimes(2)
    expect(message(1)).toMatchObject({ notification: { title: 'Your reel is ready' } })
    push.stop()
    push = open()
    await push.resume()
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it('off, removed or paired again: nobody hears twice, or at all', async () => {
    await subscribe()
    const again = h.auth.issue('Same phone')
    await subscribe({}, { authorization: `Bearer ${again.token}` })
    expect([push.has(h.deviceId), push.has(again.deviceId)]).toEqual([false, true])
    h.auth.revoke(again.deviceId)
    expect(push.has(again.deviceId)).toBe(false)
    await subscribe()
    await h.app.inject({ method: 'DELETE', url: '/api/push', headers: h.headers })
    await push.notify('reel-ready', projectId)
    expect(sent).not.toHaveBeenCalled()
  })

  it('exports: finished and failed ones, once each', async () => {
    await subscribe()
    for (const e of [
      job({ status: 'running' }),
      job({}),
      job({}),
      job({ id: 'j2', status: 'cancelled' }),
      job({ id: 'j3', kind: 'proxy' }),
      job({ id: 'j4', status: 'failed' }),
    ])
      push.onEvent(e)
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(2))
    expect(
      [0, 1].map((i) => (message(i) as { notification: { title: string } }).notification.title),
    ).toEqual(['Your video is ready', 'The export failed'])
  })

  it('refuses what is no subscription', async () => {
    for (const bad of [
      { endpoint: 'https://127.0.0.1/x' },
      { keys: { p256dh: 'AAAA', auth: phone.auth } },
      { origin: 'javascript:alert(1)' },
    ])
      expect((await subscribe(bad)).statusCode).toBe(400)
    expect((await subscribe({}, { authorization: 'Bearer no' })).statusCode).toBe(401)
    expect(push.has(h.deviceId)).toBe(false)
  })
})
