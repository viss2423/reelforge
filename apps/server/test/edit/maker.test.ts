/** A reel is finished by the host from the moment its clips are there, whatever the phone does. */
import {
  READ_VERSION,
  createProject,
  mainTrack,
  reelLength,
  type Asset,
  type Project,
  type ReelStatus,
  type Job,
} from '@reelforge/core'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import * as headless from '../../../web/src/headless.ts'
import { matteModelPath } from '../../src/ai/matte/models.ts'
import { parakeetFiles } from '../../src/ai/transcribe/parakeet.ts'
import type { JobDefinition } from '../../src/contracts.ts'
import { piecesOf, sheets } from '../../src/media/paper/index.ts'
import type { MakerDeps } from '../../src/reels/maker.ts'
import { delay, log, tempData } from '../helpers.ts'
import { makeApp, type Harness, type HarnessOptions } from '../http/harness.ts'

/** Paper is asked for with every reel; making it is FFmpeg's work, and tested by itself. */
vi.mock(import('../../src/media/paper/index.ts'), async (load) => ({
  ...(await load()),
  sheets: vi.fn<typeof sheets>(async () => []),
  piecesOf: vi.fn<typeof piecesOf>(async () => []),
}))

const song: Asset = {
  id: 'song',
  kind: 'audio',
  name: 'One.mp3',
  size: 1,
  mime: 'audio/mpeg',
  createdAt: '2026-01-01T00:00:00Z',
  duration: 60_000_000,
  hasAudio: true,
  hasVideo: false,
  proxy: 'not-needed',
  thumbnails: 'ready',
  waveform: 'ready',
  beats: Array.from({ length: 120 }, (_, i) => i * 500_000),
}

/** Reads a photo like the host does; a file that starts with `x` cannot be read. */
const probe: JobDefinition = {
  kind: 'probe',
  resource: 'io',
  defaultPriority: 0,
  handler: async (ctx) => {
    const id = ctx.job.assetId!
    const bad = ctx.store.getAsset(id)!.name.startsWith('x')
    const asset = ctx.store.patchAsset(
      id,
      bad
        ? { thumbnails: 'failed', proxy: 'failed', waveform: 'failed' }
        : {
            width: 1080,
            height: 1440,
            hasVideo: true,
            thumbnails: 'ready',
            proxy: 'not-needed',
            waveform: 'not-needed',
          },
    )
    ctx.emit({ type: 'asset', asset })
    if (bad) throw new Error('unreadable')
  },
}

let h: Harness
let release: (() => void) | undefined
/** What was asked of the songs that were taken. */
const taken: { length?: number; build?: boolean }[] = []
/** The songs that were taken; the library offers another one every time. */
const songs: string[] = []
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  release?.()
  release = undefined
  taken.length = 0
  songs.length = 0
  await h.cleanup()
  for (const c of cleanups.splice(0)) await c()
})

/** The host with the real edit; only the song library is a stand-in. `held`: it has to wait. */
interface Host extends HarnessOptions {
  held?: boolean
  /** So often the song library has nothing to offer before it does. */
  empty?: number
  maker?: Partial<MakerDeps>
}
const host = async (o: Host = {}) => {
  let empty = o.empty ?? 0
  const gate = o.held ? new Promise<void>((r) => (release = r)) : undefined
  h = await makeApp({
    ...o,
    definitions: [probe, ...(o.definitions ?? [])],
    reels: {
      load: () =>
        Promise.resolve({
          ...headless,
          musicOver: () => ({
            suggest: async (_req, signal) => {
              await Promise.race([
                gate,
                new Promise((_, no) =>
                  signal?.addEventListener('abort', () => no(signal.reason as Error)),
                ),
              ])
              return empty-- > 0 ? [] : [{ id: `t${songs.length + 1}`, title: 'One' }]
            },
            import: async (track, _signal, length, build) => {
              taken.push({ length, build })
              songs.push(track.id)
              h.store.putAsset(song)
              return { asset: song, beats: song.beats! }
            },
          }),
        } as typeof headless),
      ...o.maker,
    },
  })
  return h
}

const newReel = (): Project => {
  const p = createProject({ name: 'Reel' })
  h.store.saveProject(p, 0)
  return p
}
const post = (url: string, payload?: object) =>
  h.app.inject({ method: 'POST', url, headers: h.headers, ...(payload ? { payload } : {}) })
const make = (id: string, clips: object[], options: object = {}) =>
  post(`/api/projects/${id}/make`, { options: { target: 5, vibe: 'natural', ...options }, clips })

/** Sends all bytes of a photo, and never says that it is complete: the app is closed by then. */
const send = async (projectId: string, slot: number, name = `${slot}.jpg`) => {
  const bytes = Buffer.from(`photo ${name} of ${projectId}`)
  const res = await post('/api/uploads', {
    name,
    size: bytes.length,
    mime: 'image/jpeg',
    reel: { projectId, slot },
  })
  const { uploadId } = res.json<{ uploadId: string }>()
  await h.app.inject({
    method: 'PUT',
    url: `/api/uploads/${uploadId}/chunks/0`,
    headers: { ...h.headers, 'content-type': 'application/octet-stream' },
    payload: bytes,
  })
}
const state = (id: string) => h.reels!.status(id)?.state
const until = (id: string, s: ReelStatus['state'] | undefined) =>
  vi.waitFor(() => expect(state(id)).toBe(s), { timeout: 20_000, interval: 20 })
const namesIn = (p: Project) =>
  mainTrack(p).clips.map((c) =>
    'assetId' in c && c.assetId ? h.store.getAsset(c.assetId)?.name : undefined,
  )
const names = (id: string) => namesIn(h.store.getProject(id)!)

it('makes the reel from fifteen photos after the phone has gone, as long as asked, with a song', async () => {
  await host()
  const p = newReel()
  const told: string[] = []
  h.bus.subscribe((e) => {
    if (e.type === 'reel' && told.at(-1) !== e.reel.state) told.push(e.reel.state)
  })
  const done: ReelStatus[] = []
  h.reels!.onDone((s) => done.push(s))
  await make(
    p.id,
    Array.from({ length: 15 }, () => ({})),
  )
  expect(state(p.id)).toBe('waiting')
  // In no particular order, as parallel uploads arrive.
  for (const i of [3, 0, 14, 1, 2, 5, 4, 7, 6, 9, 8, 11, 10, 13, 12]) await send(p.id, i)
  await until(p.id, 'ready')
  const made = h.store.getProject(p.id)!
  expect(reelLength(made)).toBe(5_000_000)
  const used = new Set(names(p.id))
  expect(used.size).toBe(15)
  expect(
    made.tracks.flatMap((t) => t.clips).some((c) => 'assetId' in c && c.assetId === 'song'),
  ).toBe(true)
  expect(told).toEqual(['waiting', 'working', 'ready'])
  expect(done.map((s) => s.state)).toEqual(['ready'])
  expect(done[0]!.revision).toBe(made.revision)
  // What the app needs to go on with it: the reel before the edit, in the order picked.
  const outcome = (
    await h.app.inject({ url: `/api/projects/${p.id}/make/outcome`, headers: h.headers })
  ).json<{ before: Project; revision: number; result: { variants: unknown[] } }>()
  expect(namesIn(outcome.before)).toEqual(Array.from({ length: 15 }, (_, i) => `${i}.jpg`))
  expect(outcome.result.variants.length).toBeGreaterThan(0)
  // Home knows it from the list.
  const list = (await h.app.inject({ url: '/api/projects', headers: h.headers })).json<
    { reel?: ReelStatus }[]
  >()
  expect(list[0]!.reel?.state).toBe('ready')
  // Put right by the host at a start: still the reel that was made, with the same way back.
  const next = h.store.saveProject(made, made.revision)
  h.reels!.corrected(p.id, made.revision, next, (q) => (q.name = 'Right'))
  expect(h.reels!.status(p.id)!.revision).toBe(next)
  const after = JSON.parse(h.reels!.outcome(p.id)!) as typeof outcome
  expect(after).toMatchObject({ revision: next, before: { name: 'Right' } })
  expect(after.result).toEqual(outcome.result)
})

it('asks for the part of the song that opens up when the pictures are quick', async () => {
  await host()
  for (const [n, build] of [
    [8, true],
    [3, false],
  ] as const) {
    const p = newReel()
    await make(
      p.id,
      Array.from({ length: n }, () => ({})),
    )
    for (let i = 0; i < n; i++) await send(p.id, i)
    await vi.waitFor(() => expect(taken).toHaveLength(1), { timeout: 20_000 })
    expect(taken.splice(0)).toEqual([{ length: 5_000_000, build }])
  }
})

it('asks for a song again when the catalogues did not answer in time', async () => {
  await host({ empty: 2, maker: { waits: { song: 5 } } })
  const p = newReel()
  await make(
    p.id,
    Array.from({ length: 3 }, () => ({})),
  )
  for (const i of [0, 1, 2]) await send(p.id, i)
  await until(p.id, 'ready')
  const clips = h.store.getProject(p.id)!.tracks.flatMap((t) => t.clips)
  expect(clips.some((c) => 'assetId' in c && c.assetId === 'song')).toBe(true)
})

it('gets the cut-outs ready while the photos are still being sent', async () => {
  const warm = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('no such model'))
  await host({ maker: { warm } })
  const p = newReel()
  await make(p.id, [{}])
  expect(warm).not.toHaveBeenCalled()
  await send(p.id, 0)
  expect(warm).toHaveBeenCalledOnce()
  // It is only a head start: without it the reel is made all the same.
  await until(p.id, 'ready')
})

/** A film of 20 s, as large as a phone makes them; its light copy is still being made. */
const film = (o: Partial<Asset> = {}): Asset => ({
  id: 'film',
  kind: 'video',
  name: 'film.mp4',
  size: 1,
  mime: 'video/mp4',
  createdAt: '2026-01-01T00:00:00Z',
  duration: 20_000_000,
  width: 2160,
  height: 3840,
  fps: 60,
  hasAudio: false,
  hasVideo: true,
  proxy: 'pending',
  thumbnails: 'ready',
  waveform: 'not-needed',
  ...o,
})

const highlights: JobDefinition = {
  kind: 'highlights',
  resource: 'cpu',
  defaultPriority: 0,
  handler: () =>
    Promise.resolve({
      ranker: 'heuristic',
      variants: [
        {
          id: 'best',
          label: 'Best',
          duration: 5_000_000,
          moments: [
            { assetId: 'film', start: 8_000_000, end: 13_000_000, role: 'hook', reason: '' },
          ],
        },
      ],
    }),
}

it('looks for the cuts of a video in its light copy, before the edit and once', async () => {
  let [begin, lighten] = [() => {}, () => {}]
  const asked: unknown[] = []
  await host({
    definitions: [
      highlights,
      {
        kind: 'proxy',
        resource: 'gpu-proxy',
        defaultPriority: 0,
        handler: async (ctx) => {
          await new Promise<void>((r) => (begin = r))
          ctx.emit({ type: 'asset', asset: ctx.store.patchAsset('film', { proxy: 'processing' }) })
          await new Promise<void>((r) => (lighten = r))
          ctx.emit({ type: 'asset', asset: ctx.store.patchAsset('film', { proxy: 'ready' }) })
        },
      },
      {
        kind: 'scenes',
        resource: 'cpu',
        defaultPriority: 0,
        handler: (ctx) => {
          asked.push([ctx.store.getAsset('film')!.proxy, ctx.payload])
          const asset = ctx.store.patchAsset('film', { scenes: [8_000_000] })
          ctx.emit({ type: 'asset', asset })
          return Promise.resolve({ scenes: [8_000_000] })
        },
      },
    ],
  })
  h.store.putAsset(film())
  h.queue.enqueue('proxy', { assetId: 'film' }, { assetId: 'film' })
  const p = newReel()
  await make(p.id, [{ assetId: 'film' }])
  await vi.waitFor(() => expect(h.reels!.status(p.id)?.message).toBe('Looking at your clips'))
  begin()
  await new Promise((r) => setTimeout(r, 200))
  expect(asked).toEqual([])
  expect(h.reels!.status(p.id)?.message).toBe('Looking at your clips')
  lighten()
  await until(p.id, 'ready')
  expect(asked).toEqual([['ready', { assetId: 'film', quick: true }]])
})

it('listens to a video before its light copy is there, and once', async () => {
  let lighten = () => {}
  const heard: unknown[] = []
  await host({
    definitions: [
      highlights,
      {
        kind: 'proxy',
        resource: 'gpu-proxy',
        defaultPriority: 0,
        handler: async (ctx) => {
          await new Promise<void>((r) => (lighten = r))
          const asset = ctx.store.patchAsset('film', { proxy: 'ready', scenes: [] })
          ctx.emit({ type: 'asset', asset })
        },
      },
      {
        kind: 'transcribe',
        resource: 'ai',
        defaultPriority: 0,
        handler: (ctx) => {
          heard.push([ctx.store.getAsset('film')!.proxy, ctx.payload])
          ctx.emit({ type: 'asset', asset: ctx.store.patchAsset('film', { transcript: [] }) })
          return Promise.resolve({ words: [], language: 'en', segments: [] })
        },
      },
    ],
  })
  const { dir } = parakeetFiles(h.paths.models)
  await mkdir(dir, { recursive: true })
  for (const f of Object.values(parakeetFiles(h.paths.models)))
    if (f !== dir) await writeFile(f, '')
  h.store.putAsset(film({ hasAudio: true }))
  h.queue.enqueue('proxy', { assetId: 'film' }, { assetId: 'film' })
  const p = newReel()
  await make(p.id, [{ assetId: 'film' }])
  await vi.waitFor(() => expect(heard).toEqual([['pending', { assetId: 'film' }]]))
  lighten()
  await until(p.id, 'ready')
  expect(heard).toHaveLength(1)
})

it('a video whose cuts and best moments cannot be found still becomes a reel, as long as asked', async () => {
  await host({
    definitions: [
      {
        kind: 'scenes',
        resource: 'cpu',
        defaultPriority: 0,
        handler: () => Promise.reject(new Error('no frames')),
      },
      { ...highlights, handler: () => Promise.reject(new Error('no moments')) },
    ],
  })
  h.store.putAsset(film({ proxy: 'ready' }))
  const p = newReel()
  await make(p.id, [{ assetId: 'film' }])
  await until(p.id, 'ready')
  expect(reelLength(h.store.getProject(p.id)!)).toBe(5_000_000)
})

it('the time left counts how large a video is, and the search for its cuts', async () => {
  const never = (kind: 'proxy' | 'scenes') => ({
    kind,
    resource: 'gpu-proxy' as const,
    defaultPriority: 0,
    handler: () => new Promise<void>(() => undefined),
  })
  const told = async (o: Partial<Asset>, options: object = {}) => {
    await host({ definitions: [never('proxy'), never('scenes')] })
    h.store.putAsset(film(o))
    h.queue.enqueue('proxy', { assetId: 'film' }, { assetId: 'film' })
    const p = newReel()
    await make(p.id, [{ assetId: 'film' }], options)
    await vi.waitFor(() => expect(h.reels!.status(p.id)?.eta).toBeGreaterThan(0))
    const { eta } = h.reels!.status(p.id)!
    await h.cleanup()
    return eta!
  }
  const large = await told({})
  expect(large).toBeGreaterThan((await told({ width: 1080, height: 1920, fps: 30 })) + 5)
  expect(large).toBeGreaterThan(await told({}, { by: 'pro' }))
  await host()
})

it('the time left counts the model that has to be loaded first', async () => {
  const told = async (warm: () => Promise<void>) => {
    await host({ maker: { warm } })
    await cutOut()
    const etas: number[] = []
    h.bus.subscribe((e) => {
      if (e.type === 'reel' && e.reel.eta) etas.push(e.reel.eta)
    })
    const p = newReel()
    await make(p.id, [{}])
    await send(p.id, 0)
    await vi.waitFor(() => expect(etas).not.toHaveLength(0), 10_000)
    return etas[0]!
  }
  const loaded = await told(() => Promise.resolve())
  await h.cleanup()
  expect(await told(() => new Promise(() => undefined))).toBeGreaterThan(loaded + 3)
})

const cutOut = async () => {
  const model = matteModelPath(h.paths, 'birefnet')
  await mkdir(path.dirname(model), { recursive: true })
  await writeFile(model, '')
}

it('lets go of the model for cut-outs, unless photos for another reel are still to come', async () => {
  const cool = vi.fn<() => void>()
  await host({ maker: { cool } })
  const [first, second] = [newReel(), newReel()]
  await make(first.id, [{}, {}])
  await make(second.id, [{}])
  for (const i of [0, 1]) await send(first.id, i)
  await until(first.id, 'ready')
  expect(cool).not.toHaveBeenCalled()
  await send(second.id, 0)
  await until(second.id, 'ready')
  expect(cool).toHaveBeenCalled()
})

it('no paper can be made: the reel is there as long as asked, with every photo', async () => {
  const broken = () => Promise.reject(new Error('no memory for a worker'))
  vi.mocked(piecesOf).mockImplementation(broken)
  vi.mocked(sheets).mockImplementation(broken)
  try {
    await host()
    const p = newReel()
    await make(
      p.id,
      Array.from({ length: 6 }, () => ({})),
      { words: 'a handmade collage' },
    )
    for (let i = 0; i < 6; i++) await send(p.id, i)
    await until(p.id, 'ready')
    expect(vi.mocked(piecesOf)).toHaveBeenCalled()
    expect(reelLength(h.store.getProject(p.id)!)).toBe(5_000_000)
    expect(new Set(names(p.id)).size).toBe(6)
  } finally {
    vi.mocked(piecesOf).mockImplementation(async () => [])
    vi.mocked(sheets).mockImplementation(async () => [])
  }
})

it('an edit of another kind stops the prints nobody needs', async () => {
  const asked: (AbortSignal | undefined)[] = []
  vi.mocked(piecesOf).mockImplementation(({ signal }) => {
    asked.push(signal)
    return new Promise((_, no) => signal?.addEventListener('abort', () => no(new Error('left'))))
  })
  try {
    await host()
    const p = newReel()
    await make(p.id, [{}, {}, {}])
    for (const i of [0, 1, 2]) await send(p.id, i)
    await until(p.id, 'ready')
    expect(asked.length).toBeGreaterThanOrEqual(3)
    expect(asked.map((s) => s?.aborted)).toEqual(asked.map(() => true))
  } finally {
    vi.mocked(piecesOf).mockImplementation(async () => [])
  }
})

/** Photos that were looked at already, each with somebody clear enough to cut out. */
const seenPhotos = (ids = ['a', 'b', 'c']): string[] => {
  for (const id of ids) {
    const photo: Asset = {
      ...song,
      id,
      kind: 'image',
      name: `${id}.jpg`,
      mime: 'image/jpeg',
      width: 640,
      height: 800,
      hasAudio: false,
      hasVideo: true,
      subject: {
        x: 0.2,
        y: 0.1,
        w: 0.5,
        h: 0.8,
        fx: 0.5,
        fy: 0.3,
        confidence: 0.95,
        source: 'face',
        faces: 1,
      },
    }
    h.store.putAsset(photo)
  }
  return ids
}

it('photos become prints while one is being cut out, not after it', async () => {
  vi.mocked(piecesOf).mockClear()
  let cut = () => {}
  await host({
    definitions: [
      {
        kind: 'matte',
        resource: 'ai',
        defaultPriority: 0,
        handler: (ctx) =>
          new Promise<void>((r) => {
            cut = r
            ctx.signal.addEventListener('abort', () => r())
          }),
      },
    ],
  })
  await cutOut()
  const ids = seenPhotos()
  const p = newReel()
  await make(
    p.id,
    ids.map((assetId) => ({ assetId })),
  )
  await vi.waitFor(
    () => expect(vi.mocked(piecesOf).mock.calls.map(([, a]) => a.id)).toEqual(ids),
    10_000,
  )
  expect(h.reels!.status(p.id)?.message).toBe('Looking at your clips')
  cut()
})

/** A job that goes on until it is told to end. */
const heldJob = (kind: JobDefinition['kind'], resource: JobDefinition['resource']) => {
  const ends: (() => void)[] = []
  const definition: JobDefinition = {
    kind,
    resource,
    defaultPriority: 0,
    handler: (ctx) =>
      new Promise<void>((r) => {
        ends.push(r)
        ctx.signal.addEventListener('abort', () => r())
      }),
  }
  return { definition, end: () => ends.splice(0).forEach((e) => e()) }
}

const cutting = () =>
  h.store.listJobs({ active: true }).flatMap((j) => (j.kind === 'matte' ? (j.assetId ?? []) : []))
/** One is made after the other. */
const endCuts = async (matte: ReturnType<typeof heldJob>) => {
  while (cutting().length) {
    matte.end()
    await new Promise((r) => setTimeout(r, 20))
  }
}

it('is ready while a cut-out it does not use is still being made', async () => {
  const matte = heldJob('matte', 'ai')
  await host({ definitions: [matte.definition], maker: { waits: { cutOuts: 20 } } })
  await cutOut()
  const p = newReel()
  await make(
    p.id,
    seenPhotos().map((assetId) => ({ assetId })),
  )
  await until(p.id, 'ready')
  expect(cutting().length).toBeGreaterThan(0)
  matte.end()
})

const known: Asset['read'] = {
  v: READ_VERSION,
  seen: true,
  palette: [{ hex: '#3366aa', share: 0.7 }],
  warmth: 0,
  contrast: 0.5,
  brightness: 0.5,
  colour: 0.5,
  light: 'day',
  shot: 'medium',
  motion: 0.3,
  moods: { playful: 0.6 },
  subjects: ['people'],
  occasions: {},
  stages: {},
  quality: 0.5,
  subject: { x: 0.2, y: 0.1, w: 0.5, h: 0.8 },
}
const isCut = (id: string): void => {
  h.store.putAsset({
    ...h.store.getAsset(id)!,
    matte: { status: 'ready', model: 'birefnet', version: 1 },
  })
}

/** Two photos are cut out, the clearest is not: which jobs began, and what the reel did then. */
const withTwoCut = async (options: object): Promise<string[]> => {
  const begun: string[] = []
  const noted = (
    kind: JobDefinition['kind'],
    priority: number,
    handler: JobDefinition['handler'],
  ): JobDefinition => ({
    kind,
    resource: 'ai',
    defaultPriority: priority,
    handler: (ctx) => {
      begun.push(`${kind}: ${h.reels!.status(p.id)?.message}`)
      return handler(ctx)
    },
  })
  await host({
    definitions: [
      noted('highlights', 35, async (ctx) => {
        await new Promise((r) => setTimeout(r, 600))
        return highlights.handler(ctx)
      }),
      noted('matte', 40, (ctx) => Promise.resolve(isCut(ctx.job.assetId!))),
    ],
  })
  await cutOut()
  const p = newReel()
  const ids = seenPhotos()
  for (const id of ids.slice(0, 2)) isCut(id)
  const last = h.store.getAsset(ids[2]!)!
  h.store.putAsset({ ...last, subject: { ...last.subject!, confidence: 0.99 } })
  h.store.putAsset(film({ proxy: 'ready', scenes: [] }))
  await make(
    p.id,
    [...ids, 'film'].map((assetId) => ({ assetId })),
    options,
  )
  await until(p.id, 'ready')
  await vi.waitFor(() => expect(begun.length).toBeGreaterThan(1), 5_000)
  return begun
}

it('with two cut out it waits for no other, and looks for the best moments first', async () => {
  const [first, second] = await withTwoCut({})
  expect(first).toMatch(/^highlights: /)
  expect(second).toMatch(/^matte: /)
  expect(second).not.toContain('Looking at your clips')
})

it('a handmade reel does not make do with two: the clearest is cut out before the edit', async () => {
  const begun = await withTwoCut({ words: 'a handmade collage' })
  expect(begun[0]).toBe('matte: Looking at your clips')
})

it('a handmade reel with a video gives its cut-outs all their time, from when they are asked for', async () => {
  const matte = heldJob('matte', 'ai')
  await host({ definitions: [highlights, matte.definition], maker: { waits: { paper: 3_000 } } })
  await cutOut()
  const p = newReel()
  // Two of the three are there: the edit itself asks for the last one.
  const ids = seenPhotos()
  // Only what was read shows whether a reel can be made by hand.
  for (const id of ids) h.store.putAsset({ ...h.store.getAsset(id)!, read: known })
  for (const id of ids.slice(0, 2)) isCut(id)
  h.store.putAsset(film({ proxy: 'ready', scenes: [], read: known }))
  let [asked, done] = [0, 0]
  h.bus.subscribe((e) => {
    if (e.type === 'job' && e.job.kind === 'matte') asked ||= Date.now()
    if (e.type === 'reel' && e.reel.message === 'Finishing') done ||= Date.now()
  })
  await make(
    p.id,
    [...ids, 'film'].map((assetId) => ({ assetId })),
    { vibe: 'natural', words: 'a handmade collage' },
  )
  await until(p.id, 'ready')
  expect(asked).toBeGreaterThan(0)
  expect(done - asked).toBeGreaterThanOrEqual(2_900)
})

it('a handmade reel nobody asked for has as many cut-outs as if the clearest had been made first', async () => {
  const matte: JobDefinition = {
    kind: 'matte',
    resource: 'ai',
    defaultPriority: 0,
    handler: async (ctx) => {
      await new Promise((r) => setTimeout(r, 3_000))
      if (!ctx.signal.aborted) isCut(ctx.job.assetId!)
    },
  }
  await host({ definitions: [matte] })
  await cutOut()
  // The number of a reel decides between looks that suit it equally: here for the handmade one.
  const p = { ...createProject({ name: 'Reel' }), id: 'reel-2525' }
  h.store.saveProject(p, 0)
  const ids = seenPhotos(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'])
  for (const id of ids) {
    const { subject, ...photo } = h.store.getAsset(id)!
    const confidence = id === 'd' || id === 'e' ? 0.99 : 0.95
    // The opening one cannot be cut out: two others are enough to begin.
    const cuts = id !== 'a' && { subject: { ...subject!, confidence } }
    h.store.putAsset({ ...photo, ...cuts, read: known })
  }
  isCut('b')
  isCut('c')
  const done: number[] = []
  const said = new Set<string>()
  h.bus.subscribe((e) => {
    if (e.type !== 'reel') return
    said.add(e.reel.message ?? '')
    if (e.reel.message === 'Finishing')
      done.push(ids.filter((id) => h.store.getAsset(id)!.matte?.status === 'ready').length)
  })
  await make(
    p.id,
    ids.map((assetId) => ({ assetId })),
  )
  await vi.waitFor(() => expect(state(p.id)).toBe('ready'), 40_000)
  expect([...said]).toContain('Cutting out your photos')
  // Six of 3 s each: more than the 15 s there are for the last ones.
  expect(done[0]).toBe(8)
}, 60_000)

it('made again, it begins only when the cut-outs of the version before are done', async () => {
  const matte = heldJob('matte', 'ai')
  const waits = { cutOuts: 20 }
  await host({ definitions: [matte.definition], maker: { waits } })
  await cutOut()
  const p = newReel()
  const clips = seenPhotos().map((assetId) => ({ assetId }))
  await make(p.id, clips)
  await until(p.id, 'ready')
  const late = cutting()
  expect(late.length).toBeGreaterThan(0)
  waits.cutOuts = 30_000
  await make(p.id, clips)
  await new Promise((r) => setTimeout(r, 1500))
  expect(h.reels!.status(p.id)).toMatchObject({
    state: 'working',
    message: 'Looking at your clips',
  })
  for (const id of late) isCut(id)
  await endCuts(matte)
  await until(p.id, 'ready')
})

it('is not ready before a cut-out that is seen in it', async () => {
  const [matte, denoise] = [heldJob('matte', 'ai'), heldJob('denoise', 'cpu')]
  await host({
    definitions: [matte.definition, denoise.definition],
    maker: { waits: { cutOuts: 20 } },
  })
  await cutOut()
  const p = newReel()
  const ids = seenPhotos()
  h.queue.enqueue('denoise', { assetId: 'a' }, { assetId: 'a' })
  await make(
    p.id,
    ids.map((assetId) => ({ assetId })),
  )
  await vi.waitFor(() => expect(h.reels!.status(p.id)?.message).toBe('Finishing'), 20_000)
  const now = h.store.getProject(p.id)!
  const cut = cutting()[0]
  const clip = mainTrack(now).clips.find((c) => 'assetId' in c && c.assetId === cut)!
  Object.assign(clip, { background: { mode: 'remove' } })
  h.store.saveProject(now, now.revision)
  denoise.end()
  await vi.waitFor(
    () => expect(h.store.listJobs({ active: true }).some((j) => j.kind === 'denoise')).toBe(false),
    5_000,
  )
  await new Promise((r) => setTimeout(r, 1500))
  expect(state(p.id)).toBe('working')
  await endCuts(matte)
  await until(p.id, 'ready')
})

it('a photo is a print as soon as it is looked at, while others are still being sent', async () => {
  const asked: [string, AbortSignal | undefined][] = []
  vi.mocked(piecesOf).mockImplementation(async ({ signal }, a) => {
    asked.push([a.id, signal])
    return []
  })
  try {
    await host()
    const seen: Asset = {
      ...song,
      id: 'seen',
      kind: 'image',
      name: 'seen.jpg',
      mime: 'image/jpeg',
      width: 640,
      height: 800,
      hasAudio: false,
      hasVideo: true,
      thumbnails: 'pending',
    }
    h.store.putAsset(seen)
    const p = newReel()
    await make(p.id, [{ assetId: 'seen' }, {}, {}])
    const looked = (kind: Job['kind'], subject?: Asset['subject']) => {
      if (subject) h.store.putAsset({ ...seen, subject })
      const at = new Date().toISOString()
      const job = { id: `j-${kind}`, kind, assetId: 'seen', status: 'done', progress: 1 } as const
      h.bus.emit({ type: 'job', job: { ...job, createdAt: at, startedAt: at, finishedAt: at } })
    }
    looked('thumbnails')
    expect(asked).toEqual([])
    const box = { x: 0.2, y: 0.1, w: 0.5, h: 0.8, fx: 0.5, fy: 0.3 }
    looked('thumbnails', { ...box, confidence: 0.95, source: 'face', faces: 1 })
    expect(asked.map(([id]) => id)).toEqual(['seen'])
    expect(h.reels!.status(p.id)?.state).toBe('waiting')
    // Its subject is separated: the cut-out follows.
    looked('matte')
    expect(asked).toHaveLength(2)
    expect(asked[1]![1]?.aborted).toBe(false)
    h.reels!.cancel(p.id)
    expect(asked[1]![1]?.aborted).toBe(true)
  } finally {
    vi.mocked(piecesOf).mockImplementation(async () => [])
  }
})

it('the clearest photos seen so far are cut out while others are still being sent', async () => {
  const cut: string[] = []
  await host({
    definitions: [
      {
        kind: 'matte',
        resource: 'ai',
        defaultPriority: 0,
        handler: (ctx) => {
          const a = h.store.getAsset(ctx.job.assetId!)!
          cut.push(a.id)
          h.store.putAsset({ ...a, matte: { status: 'ready', model: 'birefnet', version: 1 } })
          return Promise.resolve()
        },
      },
    ],
  })
  await cutOut()
  const at = new Date().toISOString()
  const photo = (id: string, confidence: number, faces: number): void =>
    h.store.putAsset({
      ...song,
      id,
      kind: 'image',
      name: `${id}.jpg`,
      mime: 'image/jpeg',
      width: 640,
      height: 800,
      hasAudio: false,
      hasVideo: true,
      subject: {
        x: 0.2,
        y: 0.1,
        w: 0.5,
        h: 0.8,
        fx: 0.5,
        fy: 0.3,
        confidence,
        source: 'face',
        faces,
      },
    })
  photo('fair', 0.6, 1)
  photo('clear', 0.9, 1)
  photo('crowd', 1, 9)
  photo('good', 0.8, 1)
  const p = newReel()
  const ids = ['fair', 'clear', 'crowd', 'good']
  await make(p.id, [...ids.map((assetId) => ({ assetId })), {}])
  expect(h.reels!.status(p.id)?.state).toBe('waiting')
  const job = {
    id: 'j1',
    kind: 'thumbnails',
    assetId: 'fair',
    status: 'done',
    progress: 1,
  } as const
  h.bus.emit({ type: 'job', job: { ...job, createdAt: at, startedAt: at, finishedAt: at } })
  // One after the other, each as the one before it is done; one with a crowd is not.
  await vi.waitFor(() => expect(cut).toEqual(['clear', 'good', 'fair']), 10_000)
})

it('a cut-out that waited for its model is not remembered as a slow one', async () => {
  let loaded = () => {}
  await host({
    maker: { warm: () => new Promise((r) => (loaded = r)) },
    definitions: [
      {
        kind: 'matte',
        resource: 'ai',
        defaultPriority: 0,
        handler: () => new Promise((r) => setTimeout(r, 1200)),
      },
    ],
  })
  h.store.putAsset({ ...song, id: 'a', kind: 'image', name: 'a.jpg', mime: 'image/jpeg' })
  h.reels!.coming('image')
  const usual = h.reels!.timings.expect('matte', 0)
  const learnt = vi.spyOn(h.reels!.timings, 'record')
  h.queue.enqueue('matte', { assetId: 'a' }, { assetId: 'a' })
  setTimeout(() => loaded(), 900)
  await vi.waitFor(() => expect(learnt.mock.calls.map((c) => c[0])).toContain('matte'), 10_000)
  expect(usual).toBeGreaterThan(0)
  expect(learnt.mock.calls.find((c) => c[0] === 'matte')![2]).toBeLessThan(700)
})

it('the time left counts that the song is listened to from start to end', async () => {
  await host({ held: true })
  const told = async () => {
    const p = newReel()
    const etas: number[] = []
    const off = h.bus.subscribe((e) => {
      if (e.type === 'reel' && e.reel.projectId === p.id && e.reel.eta) etas.push(e.reel.eta)
    })
    await make(p.id, [{}])
    await send(p.id, 0)
    await vi.waitFor(() => expect(etas).not.toHaveLength(0), 10_000)
    off()
    return etas[0]!
  }
  for (let i = 0; i < 6; i++) h.reels!.timings.record('probe', 0, 300)
  const before = await told()
  for (let i = 0; i < 6; i++) h.reels!.timings.record('probe:audio', 0, 40_000)
  expect(await told()).toBeGreaterThan(before + 15)
})

it('the time left counts paper when it is asked for, or chosen, and not before', async () => {
  let choose: ((handmade: boolean) => Promise<void>) | undefined
  await host({
    maker: {
      load: () =>
        Promise.resolve({
          ...headless,
          autoEdit: async (flow: headless.FlowContext) => {
            const handmade = await new Promise<boolean>((r) => {
              choose = async (yes) => r(yes)
            })
            if (handmade) flow.report(0.9, 'Cutting out your photos…')
            await headless.sleep(handmade ? 3000 : 0, flow.signal)
            flow.report(0.97, 'Editing…')
            await headless.sleep(100, flow.signal)
            throw new Error('that is enough')
          },
        } as unknown as typeof headless),
    },
  })
  for (let i = 0; i < 6; i++) {
    h.reels!.timings.record('plan', 3, 2000)
    h.reels!.timings.record('song', 0, 300)
    h.reels!.timings.record('paper', 3, 20_000)
  }
  const told = async (options: object) => {
    choose = undefined
    const p = newReel()
    const said: { eta: number; message: string }[] = []
    h.bus.subscribe((e) => {
      const { projectId, eta, message } = e.type === 'reel' ? e.reel : {}
      if (projectId === p.id && eta) said.push({ eta, message: message ?? '' })
    })
    await make(p.id, [{}, {}, {}], { autoMusic: false, ...options })
    for (const i of [0, 1, 2]) await send(p.id, i)
    await vi.waitFor(() => expect(choose).toBeDefined(), 10_000)
    return said
  }
  expect((await told({ words: 'a handmade collage' }))[0]!.eta).toBeGreaterThan(18)
  await choose!(false)
  const said = await told({})
  await headless.sleep(4000)
  expect(Math.max(...said.map((x) => x.eta))).toBeLessThan(12)
  // It may still go up: until then it is never said to be nearly done.
  expect(Math.min(...said.map((x) => x.eta))).toBeGreaterThan(5)
  // The handmade look is the best for these photos: told anew, together with that message.
  await choose!(true)
  await vi.waitFor(() => expect(Math.max(...said.map((x) => x.eta))).toBeGreaterThan(15), 5000)
  await headless.sleep(2000)
  const up = said.filter((x, i) => i > 0 && x.eta > said[i - 1]!.eta + 2)
  expect(up).toHaveLength(1)
  expect(up[0]!.message).toBe('Cutting out your photos')
  expect(said.findIndex((x) => x.message === up[0]!.message)).toBe(said.indexOf(up[0]!))
})

it('is not ready while something it plays is still being made', async () => {
  let finish = () => {}
  await host({
    definitions: [
      {
        kind: 'proxy',
        resource: 'gpu-proxy',
        defaultPriority: 0,
        handler: () => new Promise<void>((r) => (finish = r)),
      },
    ],
  })
  const p = newReel()
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(3))
  const [first] = mainTrack(h.store.getProject(p.id)!).clips
  const assetId = 'assetId' in first! ? first.assetId : ''
  h.queue.enqueue('proxy', { assetId }, { assetId })
  await vi.waitFor(() => expect(h.reels!.status(p.id)?.message).toBe('Finishing'), 10_000)
  expect(state(p.id)).toBe('working')
  finish()
  await until(p.id, 'ready')
})

it('goes on after a restart, once, and does not edit twice', async () => {
  const { paths, cleanup } = await tempData()
  cleanups.push(cleanup)
  await host({ data: paths, held: true })
  const p = newReel()
  await make(p.id, [{}, {}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(3))
  await h.cleanup()
  // Still waiting for the fourth; then closed in the middle of the edit.
  await host({ data: paths, held: true })
  expect(state(p.id)).toBe('waiting')
  await send(p.id, 3)
  await vi.waitFor(() => expect(state(p.id)).toBe('working'))
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(4))
  await new Promise((r) => setTimeout(r, 300))
  await h.cleanup()
  await host({ data: paths })
  await until(p.id, 'ready')
  const { revision } = h.store.getProject(p.id)!
  await h.cleanup()
  await host({ data: paths })
  await new Promise((r) => setTimeout(r, 200))
  expect(state(p.id)).toBe('ready')
  expect(h.store.getProject(p.id)!.revision).toBe(revision)
  expect(new Set(names(p.id)).size).toBe(4)
})

it('closed between the edit and ready: goes on waiting, and edits nothing again', async () => {
  const { paths, cleanup } = await tempData()
  cleanups.push(cleanup)
  const slow = (handler: () => Promise<void>) => ({
    data: paths,
    definitions: [
      { kind: 'proxy' as const, resource: 'gpu-proxy' as const, defaultPriority: 0, handler },
    ],
  })
  await host(slow(() => new Promise(() => undefined)))
  const p = newReel()
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(3))
  const [first] = mainTrack(h.store.getProject(p.id)!).clips
  const assetId = 'assetId' in first! ? first.assetId : ''
  h.queue.enqueue('proxy', { assetId }, { assetId })
  await vi.waitFor(() => expect(h.reels!.status(p.id)?.message).toBe('Finishing'), 10_000)
  const { revision } = h.store.getProject(p.id)!
  await h.cleanup()

  let finish = () => {}
  await host(slow(() => new Promise<void>((r) => (finish = r))))
  const done: ReelStatus[] = []
  h.reels!.onDone((s) => done.push(s))
  await vi.waitFor(() => expect(h.reels!.status(p.id)?.message).toBe('Finishing'))
  await new Promise((r) => setTimeout(r, 300))
  expect(state(p.id)).toBe('working')
  finish()
  await until(p.id, 'ready')
  expect(h.store.getProject(p.id)!.revision).toBe(revision)
  expect(done.map((s) => s.state)).toEqual(['ready'])
})

it('keeps what the creator did to the clips meanwhile, and says nothing about ready', async () => {
  await host({ held: true })
  const p = newReel()
  const done: ReelStatus[] = []
  h.reels!.onDone((s) => done.push(s))
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(3))
  await new Promise((r) => setTimeout(r, 200))
  const theirs = structuredClone(h.store.getProject(p.id)!)
  mainTrack(theirs).clips[1]!.duration = 1_234_000
  await h.app.inject({
    method: 'PUT',
    url: `/api/projects/${p.id}`,
    headers: h.headers,
    payload: { project: theirs, expectedRevision: theirs.revision, deviceId: 'phone' },
  })
  release!()
  await until(p.id, undefined)
  expect(mainTrack(h.store.getProject(p.id)!).clips[1]!.duration).toBe(1_234_000)
  expect(done).toEqual([])
})

it('a text put over the reel meanwhile stays, with the edit under it', async () => {
  await host({ held: true })
  const p = newReel()
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(names(p.id)).toHaveLength(3))
  await new Promise((r) => setTimeout(r, 200))
  const theirs = { ...h.store.getProject(p.id)!, name: 'My name for it' }
  await h.app.inject({
    method: 'PUT',
    url: `/api/projects/${p.id}`,
    headers: h.headers,
    payload: { project: theirs, expectedRevision: theirs.revision, deviceId: 'phone' },
  })
  release!()
  await until(p.id, 'ready')
  expect(h.store.getProject(p.id)!.name).toBe('My name for it')
  expect(headless.isEdited(h.store.getProject(p.id)!)).toBe(true)
})

it('cancelled: no edit, and no photo is lost', async () => {
  await host()
  const p = newReel()
  await make(p.id, [{}, {}, {}])
  await send(p.id, 0)
  await post(`/api/projects/${p.id}/make/cancel`)
  expect(state(p.id)).toBeUndefined()
  await send(p.id, 2)
  await send(p.id, 1)
  await vi.waitFor(() => expect(names(p.id)).toEqual(['0.jpg', '1.jpg', '2.jpg']))
  await h.queue.idle()
  expect(headless.isEdited(h.store.getProject(p.id)!)).toBe(false)
})

it('cancelled in the middle of the edit, which still says something: it is only cancelled', async () => {
  let editing: (() => void) | undefined
  const said = vi.fn<() => void>()
  await host({
    maker: {
      load: () =>
        Promise.resolve({
          ...headless,
          autoEdit: async (flow: headless.FlowContext) => {
            await new Promise<void>((r) => (editing = r))
            flow.report(0.9, 'Cutting out your photos…')
            said()
            flow.signal.throwIfAborted()
            throw new Error('not cancelled')
          },
        } as unknown as typeof headless),
    },
  })
  const p = newReel()
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await vi.waitFor(() => expect(editing).toBeDefined(), 10_000)
  const errors = vi.spyOn(log, 'error')
  const [job] = h.store.listJobs({ active: true }).filter((j) => j.kind === 'autoedit')
  await post(`/api/projects/${p.id}/make/cancel`)
  editing!()
  await h.queue.idle()
  expect(said).toHaveBeenCalledOnce()
  expect(h.store.getJob(job!.id)!.status).toBe('cancelled')
  expect(state(p.id)).toBeUndefined()
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
})

it('goes on without a clip that never came, and one that cannot be read', async () => {
  await host()
  const p = newReel()
  await make(p.id, [{}, {}, {}, {}])
  await send(p.id, 0)
  await send(p.id, 1, 'x.jpg')
  await send(p.id, 2)
  await vi.waitFor(() => expect(names(p.id)).toEqual(['0.jpg', '2.jpg']))
  expect(h.reels!.status(p.id)!.clips).toEqual({ there: 3, of: 4, missing: [3], lost: 1 })
  await post(`/api/projects/${p.id}/make/go`)
  await until(p.id, 'ready')
  expect(h.reels!.status(p.id)).toMatchObject({
    message: '1 clip could not be read',
    clips: { lost: 1 },
  })
})

/** Seven of eight arrive before the phone is put away. */
const nearlyAll = async (): Promise<[Project, string[]]> => {
  await host({ maker: { waits: { clips: 1500 } } })
  const p = newReel()
  const said: string[] = []
  h.reels!.onDone((s) => said.push(`${s.state} ${s.message}`))
  await make(
    p.id,
    Array.from({ length: 8 }, () => ({})),
  )
  for (const i of [0, 1, 2, 4, 5, 6, 7]) await send(p.id, i)
  await until(p.id, 'ready')
  expect(said).toEqual(['ready 1 clip did not arrive'])
  expect(h.reels!.status(p.id)!.clips).toEqual({ there: 7, of: 8, missing: [3] })
  expect(new Set(names(p.id)).size).toBe(7)
  return [p, said]
}
const complete = (id: string) =>
  vi.waitFor(
    () =>
      expect(h.reels!.status(id)).toMatchObject({
        state: 'ready',
        message: 'Ready',
        clips: { missing: [] },
      }),
    { timeout: 20_000, interval: 20 },
  )
const EIGHT = Array.from({ length: 8 }, (_, i) => `${i}.jpg`)

it('one clip never came: made without it, and once more when it comes by itself', async () => {
  const [p, said] = await nearlyAll()
  const first = h.store.getProject(p.id)!
  const seen: string[] = []
  const there: (Project | undefined)[] = []
  const adding: unknown[] = []
  h.bus.subscribe((e) => {
    if (e.type === 'project') seen.push(`revision ${e.revision - first.revision}`)
    if (e.type === 'reel' && e.reel.state === 'working' && !seen.includes(e.reel.message)) {
      seen.push(e.reel.message)
      adding.push(e.reel.adding)
      there.push(h.store.getProject(p.id))
    }
  })
  await send(p.id, 3)
  await complete(p.id)
  expect(seen).toEqual(['Adding the photo that arrived late', 'revision 1'])
  // Until then the finished reel is there to look at, and to save.
  expect(adding).toEqual([true])
  expect(there).toEqual([first])
  const made = h.store.getProject(p.id)!
  expect([new Set(names(p.id)).size, reelLength(made)]).toEqual([8, 5_000_000])
  // The same reel with one photo more: not another song.
  expect(songs).toEqual(['t1', 't1'])
  // As if it had been there from the start, also after Undo.
  const { before } = JSON.parse(h.reels!.outcome(p.id)!) as { before: Project }
  expect(namesIn(before)).toEqual(EIGHT)
  expect(headless.isEdited(before)).toBe(false)
  // They know already.
  expect(said).toHaveLength(1)
}, 60_000)

it('one clip never came: added by a tap it is made with it, or stays when none is sent', async () => {
  const [p, said] = await nearlyAll()
  const { revision } = h.store.getProject(p.id)!
  // Tapped, and the connection is gone: the finished reel is not touched.
  const asked = await post(`/api/projects/${p.id}/make/clips`, { count: 0 })
  expect(asked.json()).toEqual({ slots: [] })
  expect(state(p.id)).toBe('waiting')
  await until(p.id, 'ready')
  expect(h.store.getProject(p.id)!.revision).toBe(revision)
  await post(`/api/projects/${p.id}/make/clips`, { count: 1 })
  await send(p.id, 3)
  await send(p.id, 8)
  await complete(p.id)
  expect(new Set(names(p.id)).size).toBe(9)
  expect(said).toEqual(['ready 1 clip did not arrive', 'ready Ready'])
}, 60_000)

it('one clip never came: a reel gone on with keeps its edit and gets the clip', async () => {
  const [p] = await nearlyAll()
  const theirs = h.store.getProject(p.id)!
  h.store.saveProject({ ...theirs, name: 'Mine' }, theirs.revision)
  await send(p.id, 3)
  await vi.waitFor(() => expect(names(p.id)).toContain('3.jpg'))
  await h.queue.idle()
  const now = h.store.getProject(p.id)!
  expect([now.name, state(p.id)]).toEqual(['Mine', undefined])
  // Their shots, as they were, and the new one.
  const ids = (q: Project) => mainTrack(q).clips.map((c) => c.id)
  expect(ids(now)).toEqual(expect.arrayContaining(ids(theirs)))
  expect(ids(now)).toHaveLength(ids(theirs).length + 1)
}, 60_000)

it('a late clip is not wanted any more while it is added: the finished reel stays', async () => {
  const [p] = await nearlyAll()
  const first = h.store.getProject(p.id)!
  const off = h.bus.subscribe((e) => {
    if (e.type === 'reel' && e.reel.state === 'working') h.reels!.cancel(p.id)
  })
  await send(p.id, 3)
  await complete(p.id)
  off()
  await h.queue.idle()
  expect(h.store.getProject(p.id)).toEqual(first)
}, 60_000)

it('gone on with while a late clip is added: their reel stays, and gets the clip', async () => {
  const [p] = await nearlyAll()
  const theirs = h.store.getProject(p.id)!
  let named = false
  h.bus.subscribe((e) => {
    if (e.type !== 'reel' || e.reel.state !== 'working' || named) return
    named = true
    h.store.saveProject({ ...theirs, name: 'Mine' }, theirs.revision)
  })
  await send(p.id, 3)
  await vi.waitFor(() => expect(names(p.id)).toContain('3.jpg'), 20_000)
  const now = h.store.getProject(p.id)!
  expect([now.name, state(p.id)]).toEqual(['Mine', undefined])
  // Their shots, as they were, and the new one.
  const ids = (q: Project) => mainTrack(q).clips.map((c) => c.id)
  expect(ids(now)).toEqual(expect.arrayContaining(ids(theirs)))
  expect(ids(now)).toHaveLength(ids(theirs).length + 1)
}, 60_000)

it('one clip never came, and the creator does without: nothing more is said of it', async () => {
  const [p] = await nearlyAll()
  await post(`/api/projects/${p.id}/make/go`)
  expect(h.reels!.status(p.id)).toMatchObject({ state: 'ready', message: 'Ready' })
}, 60_000)

it('photos of the library and added ones are in the order picked', async () => {
  await host()
  const p = newReel()
  await make(p.id, [{}])
  await send(p.id, 0, 'old.jpg')
  await until(p.id, 'ready')
  const old = h.store.listAssets().find((a) => a.name === 'old.jpg')!
  const q = newReel()
  await make(q.id, [{}, { assetId: old.id }, {}])
  const more = await post(`/api/projects/${q.id}/make/clips`, { count: 1 })
  expect(more.json()).toEqual({ slots: [3] })
  for (const i of [3, 2]) await send(q.id, i)
  await vi.waitFor(() => expect(names(q.id)).toEqual(['old.jpg', '2.jpg', '3.jpg']))
  await send(q.id, 0)
  await vi.waitFor(() => expect(names(q.id)[0]).toBe('0.jpg'))
  await until(q.id, 'ready')
})

it('says when it failed, tries again when asked, and forgets a deleted reel', async () => {
  let broken = true
  await host({
    maker: {
      load: () =>
        Promise.resolve({
          ...headless,
          autoEdit: (...args: Parameters<typeof headless.autoEdit>) =>
            broken ? Promise.reject(new Error('no luck')) : headless.autoEdit(...args),
          musicOver: () => ({ suggest: async () => [], import: () => Promise.reject(new Error()) }),
        } as typeof headless),
    },
  })
  const p = newReel()
  const done: ReelStatus[] = []
  h.reels!.onDone((s) => done.push(s))
  await make(p.id, [{}, {}, {}])
  for (const i of [0, 1, 2]) await send(p.id, i)
  await until(p.id, 'failed')
  expect(h.reels!.status(p.id)!.error).toBe('no luck')
  broken = false
  await post(`/api/projects/${p.id}/make/again`)
  await until(p.id, 'ready')
  expect(done.map((s) => s.state)).toEqual(['failed', 'ready'])
  await h.app.inject({ method: 'DELETE', url: `/api/projects/${p.id}`, headers: h.headers })
  expect(h.reels!.statuses().size).toBe(0)
})

it('a reel it never made is an answer, not an error', async () => {
  await host()
  const p = newReel()
  const ask = (id: string) =>
    h.app.inject({ url: `/api/projects/${id}/make`, headers: h.headers }).then((r) => r.statusCode)
  expect(await ask(p.id)).toBe(204)
  expect(await ask('p_unknown')).toBe(404)
  await make(p.id, [{}])
  expect(await ask(p.id)).toBe(200)
})

it('only its own requests get in without a paired device', async () => {
  await host()
  const ask = (secret: string) =>
    h.app.inject({ url: '/api/projects', headers: { 'x-reelforge-host': secret } })
  expect((await ask('0'.repeat(64))).statusCode).toBe(401)
  expect((await ask(h.reels!.token)).statusCode).toBe(200)
})

it('says once that the rest is still on the phone, also when single photos still trickle in', async () => {
  await host({ maker: { waits: { clips: 150 } } })
  const p = newReel()
  const said: string[] = []
  h.reels!.onDone((s) => said.push(`${s.state} ${s.clips?.missing.length}`))
  await make(p.id, [{}, {}, {}])
  await send(p.id, 0)
  await vi.waitFor(() => expect(said).toEqual(['waiting 2']), 15_000)
  // A closed app gets one through now and then: that is no reason to say it again.
  await send(p.id, 1)
  await delay(12_000)
  expect(said).toEqual(['waiting 2'])
  // More photos can only be added in the open app.
  h.reels!.expect(p.id, 1)
  await vi.waitFor(() => expect(said).toEqual(['waiting 2', 'waiting 2']), 15_000)
  await send(p.id, 2)
  await send(p.id, 3)
  await until(p.id, 'ready')
  expect(said.at(-1)).toBe('ready 0')
}, 60_000)

it('tells of a reel that was interrupted too often', async () => {
  const { paths, cleanup } = await tempData()
  cleanups.push(cleanup)
  await host({ data: paths, held: true })
  const p = newReel()
  await make(p.id, [{}])
  await send(p.id, 0)
  await vi.waitFor(() => expect(state(p.id)).toBe('working'))
  await h.cleanup()
  // The queue has given the job up.
  const db = new DatabaseSync(paths.db)
  db.exec("DELETE FROM jobs WHERE kind = 'autoedit'")
  db.close()
  const said: string[] = []
  const onDone = (s: ReelStatus) => said.push(s.state)
  await host({ data: paths, listen: onDone })
  expect([state(p.id), said]).toEqual(['failed', ['failed']])
})

it('tells what the last reels look like, whoever edited them', async () => {
  await host()
  const save = (name: string, had: string[], at: string) => {
    const p = newReel()
    const now = h.store.getProject(p.id)!
    h.store.saveProject({ ...now, name, ideas: { had, at } }, now.revision)
    return p.id
  }
  const phone = save('Phone', ['collage', 'chapters'], '2026-01-02T00:00:00.000Z')
  const made = save('Host', ['match'], '2026-01-01T00:00:00.000Z')
  newReel()
  const ask = async (): Promise<unknown> =>
    (await h.app.inject({ method: 'GET', url: '/api/reels/ideas', headers: h.headers })).json()
  expect(await ask()).toEqual([
    { id: phone, idea: 'collage' },
    { id: made, idea: 'match' },
  ])
  // The phone has it edited anew: that is what the reel is now.
  const p = h.store.getProject(phone)!
  h.store.saveProject(
    { ...p, ideas: { had: ['closer', ...p.ideas!.had], at: '2026-01-03T00:00:00.000Z' } },
    p.revision,
  )
  expect(await ask()).toEqual([
    { id: phone, idea: 'closer' },
    { id: made, idea: 'match' },
  ])
})
