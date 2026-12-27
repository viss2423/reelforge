// Fetches a small library of free songs once, from the app's own sources (kept in a cache).
// node songs.mjs <app dir> <data dir> <photos dir> <out dir>
import fs from 'node:fs'
import path from 'node:path'
const { startServer, pair, J } = await import('./make.mjs')
const dir = path.join(process.argv[3], 'music', 'tracks')
const WANT = [
  'happy pop',
  'upbeat house',
  'lofi chill',
  'acoustic folk',
  'romantic piano',
  'energetic electronic',
  'cinematic epic',
  'indian sitar',
  'hip hop',
  'funk',
  'synthwave',
  'party dance',
]
const count = () => {
  try {
    return fs.readdirSync(dir).length
  } catch {
    return 0
  }
}
if (count() < 10) {
  const srv = await startServer({ REELFORGE_MUSIC_ONLINE: '1' })
  try {
    await pair()
    const got = new Set()
    for (let round = 0; round < 3 && got.size < 14; round++)
      for (const q of WANT) {
        if (got.size >= 14) break
        const r = await J('GET', '/api/music/search?q=' + encodeURIComponent(q) + '&limit=8').catch(
          (e) => (console.log(q, e.message), {}),
        )
        const t = (r.tracks ?? []).find(
          (x) => !got.has(x.id) && x.duration > 45_000_000 && x.duration < 420_000_000,
        )
        if (!t) continue
        try {
          await J('POST', '/api/music/import', { trackId: t.id })
          got.add(t.id)
          console.log(q, '->', t.title, '-', t.artist)
        } catch (e) {
          console.log(q, e.message)
        }
      }
  } finally {
    srv.kill()
  }
}
console.log('songs', count())
