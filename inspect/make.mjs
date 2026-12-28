// Makes real reels over HTTP, as the phone does, and saves each as a film.
// node make.mjs <app dir> <data dir> <photos dir> <out dir> <cases.json> [shard] [shards]
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const [app, data, photosDir, out, casesFile, shard = '0', shards = '1'] = process.argv.slice(2)
const PORT = 19443
const B = `https://localhost:${PORT}`
const nap = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const POOL = read(new URL('./photos.json', import.meta.url))
fs.mkdirSync(out, { recursive: true })

export const startServer = async (env = {}) => {
  const log = fs.openSync(path.join(out, 'server.log'), 'a')
  const srv = spawn(process.execPath, ['src/index.ts'], {
    cwd: path.join(app, 'apps/server'),
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      REELFORGE_DATA: data,
      REELFORGE_HTTPS_PORT: String(PORT),
      REELFORGE_HTTP_PORT: String(PORT + 1),
      REELFORGE_WEB_DIST: path.join(out, 'noweb'),
      REELFORGE_TEST_PAIR_CODE: '246810',
      REELFORGE_MUSIC_ONLINE: '0',
      NODE_ENV: 'test',
      // Dates as they are written here: "27 December".
      LANG: 'en_GB.UTF-8',
      LC_ALL: 'en_GB.UTF-8',
      ...env,
    },
  })
  for (let i = 0; i < 180; i++) {
    if (srv.exitCode !== null) throw new Error('the server ended, see server.log')
    if (
      await fetch(B + '/api/health').then(
        (r) => r.ok,
        () => false,
      )
    )
      return srv
    await nap(1000)
  }
  throw new Error('the server did not start')
}
let H = {}
export const J = async (method, url, body) => {
  const r = await fetch(B + url, {
    method,
    headers: { ...H, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${t.slice(0, 300)}`)
  return t ? JSON.parse(t) : undefined
}
export const pair = async () => {
  const p = await J('POST', '/api/pair', { code: '246810', deviceName: 'inspector' })
  H = { authorization: 'Bearer ' + p.token }
  return p
}
export const pairing = pair

/** The photos of a case: `sets` in turn, only those with the wanted shape and people. */
const pick = (c) => {
  if (c.ids) return c.ids.map((id) => ({ id }))
  const pools = c.sets.map((s) =>
    POOL[s].filter(
      (p) =>
        (!c.shape || c.shape === 'mixed' || (c.shape === 'up') === p.h > p.w) &&
        (c.people === undefined || c.people === p.people) &&
        fs.existsSync(path.join(photosDir, p.id + '.jpg')),
    ),
  )
  const got = []
  for (let i = c.from ?? 0; got.length < c.n && i < 200; i++)
    for (const pool of pools) if (pool[i] && got.length < c.n) got.push(pool[i])
  // Mixed: upright ones are rare, so they come first.
  if (c.shape === 'mixed') {
    const up = c.sets.flatMap((s) => POOL[s].filter((p) => p.h > p.w)).slice(0, c.n >> 1)
    const rest = got.filter((p) => p.h <= p.w)
    const both = []
    for (let i = 0; both.length < c.n && i < 200; i++) {
      if (up[i]) both.push(up[i])
      if (rest[i] && both.length < c.n) both.push(rest[i])
    }
    return both
  }
  return got
}

/** What a phone writes into a photo: when it was taken. */
const taken = (jpeg, when) => {
  const text = Buffer.from(when + '\0')
  const tiff = Buffer.alloc(8 + 18 + 18)
  tiff.write('II', 0)
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4)
  const entry = (at, tag, type, count, value) => {
    tiff.writeUInt16LE(1, at)
    tiff.writeUInt16LE(tag, at + 2)
    tiff.writeUInt16LE(type, at + 4)
    tiff.writeUInt32LE(count, at + 6)
    tiff.writeUInt32LE(value, at + 10)
  }
  entry(8, 0x8769, 4, 1, 26)
  entry(26, 0x9003, 2, text.length, 44)
  const body = Buffer.concat([Buffer.from('Exif\0\0'), tiff, text])
  const head = Buffer.alloc(4)
  head.writeUInt16BE(0xffe1, 0)
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)])
}
const two = (n) => String(n).padStart(2, '0')

const upload = async (projectId, slot, file, mime, day) => {
  // Never the same bytes twice: the host does not take a photo it already has.
  const tail = randomBytes(8)
  const box = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from('free'), tail])
  const b = Buffer.concat([
    mime === 'image/jpeg' && day
      ? taken(
          fs.readFileSync(file),
          `${day} ${two(9 + Math.floor(slot / 6))}:${two((slot * 7) % 60)}:00`,
        )
      : fs.readFileSync(file),
    mime === 'video/mp4' ? box : tail,
  ])
  const u = await J('POST', '/api/uploads', {
    name: path.basename(file),
    size: b.length,
    mime,
    chunkSize: 4 << 20,
    reel: { projectId, slot },
  })
  for (let k = 0; k * u.chunkSize < b.length; k++) {
    const r = await fetch(`${B}/api/uploads/${u.uploadId}/chunks/${k}`, {
      method: 'PUT',
      headers: { ...H, 'content-type': 'application/octet-stream' },
      body: b.subarray(k * u.chunkSize, (k + 1) * u.chunkSize),
    })
    if (!r.ok) throw new Error('chunk ' + r.status)
  }
}
const until = async (what, ms, get) => {
  for (const t = Date.now(); Date.now() - t < ms; await nap(500)) {
    const x = await get()
    if (x) return x
  }
  throw new Error(`${what}: not done after ${ms / 1000} s`)
}
const make = async (id, options, clips) => {
  await J('POST', `/api/projects/${id}/make`, { options, clips })
}
const ready = (id) =>
  until('reel', 900_000, async () => {
    const s = await J('GET', `/api/projects/${id}/make`)
    if (s?.state === 'failed') throw new Error('reel failed: ' + s.error)
    return s?.state === 'ready' && s
  })

const save = async (id, dir, c, sent) => {
  fs.mkdirSync(dir, { recursive: true })
  const project = await J('GET', `/api/projects/${id}`)
  const assets = await J('GET', '/api/assets')
  const plain = (x) => /^paper-(.+)-(?:t\d+|c\d+-\d+)$/.exec(x ?? '')?.[1] ?? x
  const ids = new Set(
    project.tracks.flatMap((t) => t.clips.flatMap((x) => [x.assetId, plain(x.assetId)])),
  )
  const outcome = await J('GET', `/api/projects/${id}/make/outcome`).catch(() => ({}))
  const r = outcome.result ?? {}
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project))
  fs.writeFileSync(
    path.join(dir, 'assets.json'),
    JSON.stringify(assets.filter((a) => ids.has(a.id))),
  )
  const ass = await fetch(`${B}/api/projects/${id}/ass`, { headers: H })
  fs.writeFileSync(path.join(dir, 'text.ass'), await ass.text())
  const t0 = Date.now()
  const job = await J('POST', '/api/jobs', {
    kind: 'export',
    projectId: id,
    payload: {
      projectId: id,
      settings: {
        resolution: c.resolution ?? '720p',
        fps: c.fps ?? 30,
        quality: 'standard',
        encoder: 'cpu',
      },
    },
  })
  await until('saving', 1_500_000, async () => {
    const j = await J('GET', '/api/jobs/' + job.id)
    if (['failed', 'cancelled'].includes(j.status)) throw new Error('saving failed: ' + j.error)
    return j.status === 'done'
  })
  const film = await fetch(`${B}/api/exports/${job.id}/file`, { headers: H })
  if (!film.ok || !film.headers.get('content-type')?.startsWith('video/mp4'))
    throw new Error('Expected an MP4 download, got HTTP ' + film.status)
  fs.writeFileSync(path.join(dir, 'film.mp4'), Buffer.from(await film.arrayBuffer()))
  return {
    // Which photo sent is which one of the project.
    assetIds: sent.map(
      (n) =>
        assets.find((a) => ids.has(a.id) && a.name?.startsWith(n.replace(/\.\w+$/, '')))?.id ??
        null,
    ),
    idea: project.ideas?.had?.[0],
    offered: r.creativeChoices?.ideas?.map((x) => x.id) ?? r.creativeChoices?.alternatives,
    signature:
      r.variants?.[0]?.plan?.creative?.signature?.id ??
      r.variants?.[0]?.plan?.creative?.signature?.name,
    song: r.music?.title,
    texts: project.tracks
      .flatMap((t) => t.clips)
      .filter((x) => x.type === 'text')
      .map((x) => x.text),
    saving: Math.round((Date.now() - t0) / 1000),
  }
}

const main = async () => {
  const cases = read(casesFile).cases.filter((_, i) => i % +shards === +shard)
  const srv = await startServer()
  const rows = []
  const note = () =>
    fs.writeFileSync(path.join(out, `reels-${shard}.json`), JSON.stringify(rows, null, 1))
  try {
    await pair()
    for (const c of cases) {
      const photos = pick(c)
      const files = photos.map((p) => [path.join(photosDir, c.large ? 'large' : '.', p.id + '.jpg'), 'image/jpeg'])
      for (const [i, v] of (c.videos ?? []).entries())
        files.splice(Math.min(files.length, i * 3 + 1), 0, [
          path.join(photosDir, '..', 'videos', v),
          'video/mp4',
        ])
      const options = {
        target: c.target,
        vibe: c.vibe ?? 'natural',
        by: 'ai',
        music: { start: 'drop', beatSync: true },
        ...(c.words ? { words: c.words } : {}),
      }
      const had = []
      let id
      for (let k = 0; k < (c.times ?? 1); k++) {
        const name = c.name + (c.times > 1 ? `-${k + 1}` : '')
        const row = {
          name,
          case: c,
          target: c.target,
          photos: files.length,
          photoIds: photos.map((p) => p.id),
          sent: files.map((f) => path.basename(f[0])),
        }
        const t0 = Date.now()
        try {
          if (c.more && id) {
            // "More creative" in the chat of the same reel.
            await make(
              id,
              { ...options, words: 'more creative', had: [...had], seed: k + 1 },
              [],
            )
          } else {
            const p = await J('POST', '/api/projects', { name })
            id = p.id ?? p.project.id
            await make(
              id,
              options,
              files.map(() => ({})),
            )
            for (const [slot, [f, mime]] of files.entries())
              await upload(id, slot, f, mime, c.day ?? '2026:12:27')
          }
          await ready(id)
          row.making = Math.round((Date.now() - t0) / 1000)
          Object.assign(row, await save(id, path.join(out, name), c, row.sent))
          if (row.idea) had.unshift(row.idea)
        } catch (err) {
          row.error = String(err?.message ?? err)
        }
        rows.push(row)
        note()
        console.log(
          JSON.stringify({
            ...row,
            case: undefined,
            photoIds: undefined,
            sent: undefined,
            assetIds: undefined,
          }),
        )
      }
    }
  } finally {
    srv.kill()
  }
}
if (casesFile?.endsWith('.json')) await main()
