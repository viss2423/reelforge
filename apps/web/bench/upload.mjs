/** Upload speed over a distant but fast link: `node bench/upload.mjs [--server 9543]`. */
import http2 from 'node:http2'
import { parseArgs } from 'node:util'
import { client, pair } from './seed.mjs'
import { slowLink } from './slow-link.mjs'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
const { values: o } = parseArgs({
  options: {
    server: { type: 'string', default: '9543' },
    runs: { type: 'string', default: '5' },
  },
})
const base = `https://localhost:${o.server}`
const { token } = await pair(base)
const link = await slowLink({ target: Number(o.server), oneWayMs: 60, bitsPerSecond: 40e6 })
const body = Buffer.alloc(8 * 1024 * 1024, 7)
const speeds = []
for (let run = 0; run < Number(o.runs); run++) {
  const up = await client(base, token)('POST', '/api/uploads', {
    name: `speed-${run}.bin`,
    size: body.length,
    mime: 'video/mp4',
  })
  const session = http2.connect(`https://localhost:${link.port}`)
  await new Promise((r) => session.once('remoteSettings', r))
  const began = performance.now()
  const req = session.request({
    ':method': 'PUT',
    ':path': `/api/uploads/${up.uploadId}/chunks/0`,
    authorization: `Bearer ${token}`,
    'content-type': 'application/octet-stream',
    'content-length': body.length,
  })
  req.end(body)
  await new Promise((resolve, reject) => req.on('end', resolve).on('error', reject).resume())
  speeds.push((body.length * 8) / 1000 / (performance.now() - began))
  session.close()
  await client(base, token)('DELETE', `/api/uploads/${up.uploadId}`)
}
await link.close()
const sorted = speeds.toSorted((a, b) => a - b)
console.log(
  `upload, 120 ms round trip, 40 Mbit/s link: ${sorted[sorted.length >> 1].toFixed(1)} Mbit/s`,
  speeds.map((s) => s.toFixed(1)),
)
