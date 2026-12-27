/**
 * Reel chat persistence, upload dedupe (content fingerprints), asset usage, safe deletes and
 * "make another reel from these".
 */
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import {
  createProject,
  fingerprintPlan,
  withoutDoubles,
  insertMediaClip,
  mainTrack,
  sheetId,
  SOUND_KIT_ID,
  tornId,
  type Asset,
  type ChatMessage,
  type Project,
} from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  backfillPictures,
  fileFingerprint,
  pictureFingerprint,
} from '../../src/media/fingerprint.ts'
import { assetDir, assetFile } from '../../src/paths.ts'
import { makeApp, type Harness } from './harness.ts'

let h: Harness
beforeEach(async () => {
  h = await makeApp({
    maxUploadBytes: 8 * 1024 * 1024,
    chunkSize: 1024 * 1024,
    definitions: [
      { kind: 'probe', resource: 'io', defaultPriority: 10, handler: async () => undefined },
    ],
  })
})
afterEach(async () => {
  await h.cleanup()
})

const api = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  h.app.inject({
    method,
    url,
    headers: Buffer.isBuffer(payload)
      ? { ...h.headers, 'content-type': 'application/octet-stream' }
      : h.headers,
    ...(payload !== undefined ? { payload: payload as object } : {}),
  })

/** The same hash the web app computes (fingerprintPlan + SHA-256). */
const fp = (bytes: Buffer): string => {
  const plan = fingerprintPlan(bytes.length)
  const hash = createHash('sha256').update(plan.prefix)
  for (const [a, b] of plan.ranges)
    hash.update(createHash('sha256').update(bytes.subarray(a, b)).digest())
  return hash.digest('hex')
}

const addAsset = async (bytes: Buffer, over: Partial<Asset> = {}): Promise<Asset> => {
  const asset: Asset = {
    id: `a${Math.random().toString(36).slice(2, 10)}`,
    kind: 'video',
    name: 'clip.mp4',
    size: bytes.length,
    mime: 'video/mp4',
    createdAt: new Date().toISOString(),
    hasAudio: true,
    hasVideo: true,
    proxy: 'ready',
    thumbnails: 'ready',
    waveform: 'ready',
    duration: 5_000_000,
    width: 1920,
    height: 1080,
    ...over,
  }
  await mkdir(assetDir(h.paths, asset.id), { recursive: true })
  await writeFile(assetFile(h.paths, asset, 'original'), bytes)
  h.store.putAsset(asset)
  return asset
}

const saveProject = (name: string, assets: Asset[]): Project => {
  const p = createProject({ name })
  for (const a of assets) insertMediaClip(p, { trackId: mainTrack(p).id, asset: a })
  h.store.saveProject(p, 0)
  return p
}

/** Uploads `bytes` through the chunk API (optionally announcing the fingerprint). */
const upload = async (bytes: Buffer, fingerprint?: string, more: object = {}) => {
  const init = await api('POST', '/api/uploads', {
    name: 'again.mp4',
    size: bytes.length,
    mime: 'video/mp4',
    ...(fingerprint ? { fingerprint } : {}),
    ...more,
  })
  if (init.statusCode === 200) return { init, chunks: 0 }
  expect(init.statusCode).toBe(201)
  const { uploadId, chunks, chunkSize } = init.json() as {
    uploadId: string
    chunks: number
    chunkSize: number
  }
  for (let i = 0; i < chunks; i++)
    await api(
      'PUT',
      `/api/uploads/${uploadId}/chunks/${i}`,
      bytes.subarray(i * chunkSize, (i + 1) * chunkSize),
    )
  return { init, chunks, complete: await api('POST', `/api/uploads/${uploadId}/complete`) }
}

describe('reel chat persistence', () => {
  it('appends, lists in order, patches and survives a store reopen', async () => {
    const p = saveProject('Chat', [])
    const url = `/api/projects/${p.id}/chat`
    expect((await api('GET', url)).json()).toEqual({ messages: [] })
    const post = await api('POST', url, {
      messages: [
        { role: 'user', text: 'make it more cinematic' },
        {
          role: 'assistant',
          text: 'Made it more cinematic',
          changes: ['Cinematic bars (1.9:1)'],
          intents: [{ kind: 'look', look: 'cinematic', amount: 1 }],
          undo: [{ op: 'replace', path: ['settings', 'letterbox'], value: undefined }],
          label: 'Chat: make it more cinematic',
        },
      ],
    })
    expect(post.statusCode).toBe(201)
    const [user, bot] = (post.json() as { messages: ChatMessage[] }).messages
    expect(user!.id).toBeTruthy()
    expect(bot!.createdAt).toBeTruthy()

    const patched = await api('PATCH', `${url}/${bot!.id}`, { undone: true })
    expect(patched.json()).toMatchObject({ id: bot!.id, undone: true })
    expect((await api('PATCH', `${url}/m_nope`, { undone: true })).statusCode).toBe(404)

    // A retried POST of the same message updates it instead of duplicating it.
    await api('POST', url, { messages: [{ ...user, text: 'make it more cinematic!' }] })
    const list = (await api('GET', url)).json() as { messages: ChatMessage[] }
    expect(list.messages.map((m) => [m.role, m.text, m.undone ?? false])).toEqual([
      ['user', 'make it more cinematic!', false],
      ['assistant', 'Made it more cinematic', true],
    ])
    expect(list.messages[1]!.undo).toHaveLength(1)
  })

  it('validates input, 404s unknown projects and is deleted with its project', async () => {
    const p = saveProject('Chat', [])
    const url = `/api/projects/${p.id}/chat`
    expect((await api('POST', url, { messages: [{ role: 'robot', text: 'x' }] })).statusCode).toBe(
      400,
    )
    expect((await api('GET', '/api/projects/p_nope/chat')).statusCode).toBe(404)
    await api('POST', url, { messages: [{ role: 'user', text: 'brighter' }] })
    expect(h.store.listChat(p.id)).toHaveLength(1)
    expect((await api('DELETE', `/api/projects/${p.id}`)).statusCode).toBe(204)
    expect(h.store.listChat(p.id)).toHaveLength(0)
  })

  it('clears a conversation', async () => {
    const p = saveProject('Chat', [])
    await api('POST', `/api/projects/${p.id}/chat`, { messages: [{ role: 'user', text: 'hi' }] })
    expect((await api('DELETE', `/api/projects/${p.id}/chat`)).statusCode).toBe(204)
    expect(h.store.listChat(p.id)).toEqual([])
  })
})

describe('upload dedupe', () => {
  it('server and client fingerprints agree (small files and multiple chunks)', async () => {
    for (const size of [10, 5 * 1024 * 1024 + 3]) {
      const bytes = randomBytes(size)
      const a = await addAsset(bytes)
      expect(await fileFingerprint(assetFile(h.paths, a, 'original'), size)).toBe(fp(bytes))
    }
  })

  it('does not reuse a same-size file with a difference outside the old sampled regions', async () => {
    const first = Buffer.alloc(8 * 1024 * 1024)
    const second = Buffer.from(first)
    second[2 * 1024 * 1024] = 1
    await addAsset(first)
    const result = await upload(second, fp(second))
    expect(result.init.statusCode).toBe(201)
    expect(result.complete?.statusCode).toBe(201)
    expect(h.store.listAssets()).toHaveLength(2)
  })

  it('coalesces concurrent uploads with identical bytes', async () => {
    const bytes = randomBytes(3000)
    const uploaded = await Promise.all([upload(bytes), upload(bytes)])
    expect(uploaded.map((result) => result.complete?.statusCode)).toEqual(
      expect.arrayContaining([200, 201]),
    )
    expect(h.store.listAssets()).toHaveLength(1)
  })

  it('a known fingerprint returns the library asset without an upload', async () => {
    const bytes = randomBytes(3000)
    const a = await addAsset(bytes)
    // The asset predates fingerprints: it is fingerprinted lazily on lookup.
    const r = await upload(bytes, fp(bytes))
    expect(r.init.statusCode).toBe(200)
    expect(r.init.json()).toMatchObject({ duplicate: true, asset: { id: a.id } })
    expect(r.chunks).toBe(0)
    expect(h.store.getAsset(a.id)?.fingerprint).toBe(fp(bytes))
    expect(h.store.listUploads()).toHaveLength(0)
  })

  it('an unknown fingerprint uploads normally and stores the fingerprint', async () => {
    const bytes = randomBytes(2500)
    const r = await upload(bytes, fp(bytes))
    expect(r.init.statusCode).toBe(201)
    expect(r.complete!.statusCode).toBe(201)
    expect((r.complete!.json() as Asset).fingerprint).toBe(fp(bytes))
  })

  it('without a fingerprint, a duplicate is recognised at completion', async () => {
    const bytes = randomBytes(2048)
    const first = (await upload(bytes)).complete!.json() as Asset
    const again = await upload(bytes)
    expect(again.complete!.statusCode).toBe(200)
    expect((again.complete!.json() as Asset).id).toBe(first.id)
    expect(h.store.listAssets()).toHaveLength(1)
  })

  describe('the same photo, picked again', () => {
    // An iPhone writes a new UUID into the notes each time.
    const picture = randomBytes(3000)
    const picked = (id: string): Buffer => Buffer.concat([Buffer.from(`notes ${id} `), picture])
    const A = '0F8FAD5B-D9CB-469F-A165-70867728950E'
    const B = '7C9E6679-7425-40DE-944B-E07FC1F90AE7'
    const seen = async (id: string) => {
      const file = path.join(h.paths.tmp, id)
      await writeFile(file, picked(id))
      return (await pictureFingerprint(file, picked(id).length))!
    }
    const photo = { name: 'again.jpg', mime: 'image/jpeg' }

    it('is not sent again, and is in the reel at once', async () => {
      const first = (await upload(picked(A), undefined, photo)).complete!.json() as Asset
      expect(first.picture).toBe(await seen(A))
      const again = await upload(picked(B), fp(picked(B)), { ...photo, picture: await seen(B) })
      expect(again.init.json()).toMatchObject({ duplicate: true, asset: { id: first.id } })
      expect(h.store.listAssets()).toHaveLength(1)
    })

    it('is recognised when it is here, from a phone that says nothing of it', async () => {
      const first = (await upload(picked(A), undefined, photo)).complete!.json() as Asset
      const again = await upload(picked(B), fp(picked(B)), photo)
      expect((again.complete!.json() as Asset).id).toBe(first.id)
      expect(h.store.listAssets()).toHaveLength(1)
    })

    it.each([
      ['one byte of the picture', 2000],
      ['one letter of another note', 2],
    ])('%s is not the same: another photo', async (_, at) => {
      await upload(picked(A), undefined, photo)
      const ids: string[] = []
      for (const id of [A, B]) {
        const other = picked(id)
        other[at]! ^= 1
        const file = path.join(h.paths.tmp, 'other')
        await writeFile(file, other)
        const picture = await pictureFingerprint(file, other.length)
        const { init, complete } = await upload(other, fp(other), { ...photo, picture })
        ids.push(((complete?.json() ?? init.json().asset) as Asset).id)
      }
      // New, and then that one picked again.
      expect(ids[0]).toBe(ids[1])
      expect(h.store.listAssets()).toHaveLength(2)
    })

    it('those that are there already are recognised from now on, and all stay', async () => {
      const image = { ...photo, kind: 'image' } as const
      const old = await addAsset(picked(A), { ...image, createdAt: '2026-01-01T00:00:00.000Z' })
      await addAsset(picked(B), { ...image, createdAt: '2026-01-02T00:00:00.000Z' })
      await backfillPictures(h.store.listAssets(), h.paths, (id, p) =>
        h.store.patchAsset(id, { picture: p }),
      )
      expect(h.store.listAssets()).toHaveLength(2)
      expect(withoutDoubles(h.store.listAssets()).map((a) => a.id)).toEqual([old.id])
      const again = await upload(picked(B.toLowerCase()), undefined, {
        ...photo,
        picture: await seen(B),
      })
      expect(again.init.json()).toMatchObject({ duplicate: true, asset: { id: old.id } })
    })
  })

  it('rejects malformed fingerprints', async () => {
    const r = await api('POST', '/api/uploads', {
      name: 'x.mp4',
      size: 10,
      mime: 'video/mp4',
      fingerprint: 'nope',
    })
    expect(r.statusCode).toBe(400)
  })
})

describe('library usage and deletes', () => {
  it('lists which projects use each asset', async () => {
    const shared = await addAsset(randomBytes(100))
    const only = await addAsset(randomBytes(101))
    const unused = await addAsset(randomBytes(102))
    const a = saveProject('A', [shared, only])
    const b = saveProject('B', [shared])
    const usage = (await api('GET', '/api/assets/usage')).json() as Record<string, unknown[]>
    expect(usage[shared.id]).toEqual(
      expect.arrayContaining([
        { id: a.id, name: 'A' },
        { id: b.id, name: 'B' },
      ]),
    )
    expect(usage[only.id]).toEqual([{ id: a.id, name: 'A' }])
    expect(usage[unused.id]).toBeUndefined()
  })

  it('refuses to delete media a reel still uses unless forced', async () => {
    const used = await addAsset(randomBytes(100))
    saveProject('A', [used])
    const r = await api('DELETE', `/api/assets/${used.id}`)
    expect(r.statusCode).toBe(409)
    expect(r.json()).toMatchObject({ error: { code: 'in_use' }, projects: [{ name: 'A' }] })
    expect((await api('DELETE', `/api/assets/${used.id}?force=1`)).statusCode).toBe(204)
    expect(h.store.getAsset(used.id)).toBeUndefined()
  })

  it('deleting a project with media=unused keeps shared media', async () => {
    const shared = await addAsset(randomBytes(100))
    const only = await addAsset(randomBytes(101))
    const a = saveProject('A', [shared, only])
    saveProject('B', [shared])
    expect((await api('DELETE', `/api/projects/${a.id}?media=unused`)).statusCode).toBe(204)
    expect(h.store.getAsset(shared.id)).toBeDefined()
    expect(h.store.getAsset(only.id)).toBeUndefined()
  })

  it('what all reels share stays, and paper goes with its photo', async () => {
    const still = { kind: 'image', name: 'x.webp' } as const
    const photo = await addAsset(randomBytes(100), still)
    const sounds = await addAsset(randomBytes(101), { ...still, id: SOUND_KIT_ID })
    const sheet = await addAsset(randomBytes(102), {
      ...still,
      id: sheetId('kraft'),
      paper: { as: 'sheet' },
    })
    const torn = await addAsset(randomBytes(103), {
      ...still,
      id: tornId(photo.id),
      paper: { as: 'torn', of: photo.id },
    })
    const a = saveProject('A', [photo, sounds, sheet])
    expect((await api('DELETE', `/api/projects/${a.id}?media=unused`)).statusCode).toBe(204)
    expect(h.store.getAsset(photo.id)).toBeUndefined()
    expect(h.store.getAsset(torn.id)).toBeUndefined()
    expect(h.store.getAsset(sounds.id)).toBeDefined()
    expect(h.store.getAsset(sheet.id)).toBeDefined()
  })

  it('deleting a project keeps all media by default', async () => {
    const only = await addAsset(randomBytes(101))
    const a = saveProject('A', [only])
    expect((await api('DELETE', `/api/projects/${a.id}`)).statusCode).toBe(204)
    expect(h.store.getAsset(only.id)).toBeDefined()
  })
})

describe('make another reel from these', () => {
  it('creates a new project from the same media, in order, without uploads', async () => {
    const one = await addAsset(randomBytes(100))
    const two = await addAsset(randomBytes(101), { kind: 'image', duration: undefined })
    const src = saveProject('Trip', [one, two, one])
    const r = await api('POST', `/api/projects/${src.id}/remake`, {})
    expect(r.statusCode).toBe(201)
    const p = r.json() as Project
    expect(p.id).not.toBe(src.id)
    expect(p.name).toBe('Trip (2)')
    const main = p.tracks.find((t) => t.kind === 'main')!.clips
    expect(main.map((c) => ('assetId' in c ? c.assetId : ''))).toEqual([one.id, two.id])
    expect(h.store.listUploads()).toHaveLength(0)
    const empty = saveProject('Empty', [])
    expect((await api('POST', `/api/projects/${empty.id}/remake`, {})).statusCode).toBe(409)
  })
})
