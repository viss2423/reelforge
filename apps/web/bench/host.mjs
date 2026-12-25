/**
 * What the host's answers cost: `node bench/host.mjs --server 9543 [--runs 30]`. Per address the
 * time until the first byte, the size, the size sent (Brotli) and, asked again with the tag of
 * the last answer, whether nothing is sent.
 */
import https from 'node:https'
import { parseArgs } from 'node:util'
import { client, pair } from './seed.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const { values: o } = parseArgs({
  options: {
    server: { type: 'string', default: '9543' },
    runs: { type: 'string', default: '30' },
  },
})
const base = `https://localhost:${o.server}`
const { token } = await pair(base)
const [project] = await client(base, token)('GET', '/api/projects')
const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false })
const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    const began = performance.now()
    https
      .get(
        base + url,
        { agent, headers: { authorization: `Bearer ${token}`, ...headers } },
        (res) => {
          let bytes = 0
          const ms = performance.now() - began
          res.on('data', (d) => (bytes += d.length))
          res.on('end', () =>
            resolve({
              ms,
              total: performance.now() - began,
              bytes,
              status: res.statusCode,
              etag: res.headers.etag,
            }),
          )
        },
      )
      .on('error', reject)
  })
const median = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
console.log(
  'address'.padEnd(34),
  'ms (max)'.padStart(14),
  'KB'.padStart(8),
  'sent'.padStart(8),
  ' again',
)
for (const url of [
  '/api/health',
  '/api/projects',
  `/api/projects/${project.id}`,
  '/api/assets',
  '/api/assets/usage',
  '/api/jobs',
  '/api/jobs?active=1',
  '/api/packs',
  '/api/system',
  '/api/trends',
  '/',
  ...process.argv.slice(2).filter((a) => a.startsWith('/')),
]) {
  const plain = await get(url)
  const times = []
  let last
  for (let i = 0; i < Number(o.runs); i++) {
    last = await get(url, { 'accept-encoding': 'br' })
    times.push(last.total)
  }
  const again = last.etag
    ? await get(url, { 'accept-encoding': 'br', 'if-none-match': last.etag })
    : undefined
  console.log(
    url.replace(project.id, ':id').padEnd(34),
    `${median(times).toFixed(1)} (${Math.max(...times).toFixed(0)})`.padStart(14),
    (plain.bytes / 1024).toFixed(1).padStart(8),
    (last.bytes / 1024).toFixed(1).padStart(8),
    '',
    again ? `${again.status} ${again.total.toFixed(1)} ms` : '-',
    last.status === 200 ? '' : last.status,
  )
}
agent.destroy()
