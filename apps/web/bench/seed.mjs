/** Fills a test server with generated clips and projects; returns the paired session. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const SOURCES = [
  'testsrc2=s=1080x1920:r=30',
  'mandelbrot=s=1080x1920:r=30',
  'life=s=270x480:r=30:mold=10:ratio=0.3,scale=1080:1920',
  'gradients=s=1080x1920:r=30:speed=0.02',
  'smptehdbars=s=1080x1920:r=30',
  'cellauto=s=270x480:r=30,scale=1080:1920',
]

/** fetch → JSON, with the pairing token once there is one. */
export const client = (base, token) => async (method, url, body) => {
  const raw = Buffer.isBuffer(body)
  const type = raw ? 'application/octet-stream' : body ? 'application/json' : undefined
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(type ? { 'content-type': type } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: raw ? body : body && JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`)
  return res.status === 204 ? undefined : res.json()
}

export const pair = (base) =>
  client(base)('POST', '/api/pair', { code: '246810', deviceName: 'bench' })

export const seed = async (base, token, { clips = 12, projects = 14, seconds = 6 } = {}) => {
  const call = client(base, token)
  const dir = await mkdtemp(path.join(tmpdir(), 'rf-bench-'))
  const ids = []
  for (let i = 0; i < clips; i++) {
    const file = path.join(dir, `clip-${i}.mp4`)
    await run('ffmpeg', [
      ...'-v error -y -f lavfi -i'.split(' '),
      `${SOURCES[i % SOURCES.length]},hue=h=${i * 30}`,
      ...`-f lavfi -i sine=f=${220 + 40 * i}:r=48000 -t ${seconds}`.split(' '),
      ...'-c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p'.split(' '),
      ...'-c:a aac -movflags +faststart'.split(' '),
      file,
    ])
    const bytes = await readFile(file)
    const size = bytes.length
    const up = await call('POST', '/api/uploads', {
      name: `clip-${i}.mp4`,
      size,
      mime: 'video/mp4',
    })
    for (let c = 0; c * up.chunkSize < size; c++)
      await call(
        'PUT',
        `/api/uploads/${up.uploadId}/chunks/${c}`,
        bytes.subarray(c * up.chunkSize, (c + 1) * up.chunkSize),
      )
    ids.push((await call('POST', `/api/uploads/${up.uploadId}/complete`)).id)
  }
  await rm(dir, { recursive: true, force: true })
  for (const until = Date.now() + 300_000; ;) {
    const assets = await call('GET', '/api/assets')
    if (!assets.some((a) => a.proxy === 'pending' || a.thumbnails === 'pending')) break
    if (Date.now() > until) throw new Error('proxies took too long')
    await new Promise((r) => setTimeout(r, 1000))
  }
  for (let p = 0; p < projects; p++)
    await call('POST', '/api/projects', {
      name: `Reel ${p + 1}`,
      assetIds: [0, 1, 2, 3].map((k) => ids[(p + k) % ids.length]),
    })
}
