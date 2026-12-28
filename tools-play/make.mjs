/** Makes the reels that are measured, from stock photos and a generated clip. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { serve, phone, BASE, HERE, sleep } from './lib.mjs'
const P = process.env.PL_PHOTOS + '/'
const s = await serve()
const photos = readdirSync(P).filter((f) => /jpg$/.test(f)).sort().map((f) => P + f)
const send = async (f, projectId, slot) => {
  const body = readFileSync(f), mime = /mp4$/.test(f) ? 'video/mp4' : 'image/jpeg'
  const up = await s.json('POST', '/api/uploads', { name: f.split('/').at(-1), size: body.length, mime, chunkSize: 4 << 20, reel: { projectId, slot } })
  for (let c = 0; c * up.chunkSize < body.length; c++)
    await fetch(`${BASE}/api/uploads/${up.uploadId}/chunks/${c}`, { method: 'PUT', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/octet-stream' }, body: body.subarray(c * up.chunkSize, (c + 1) * up.chunkSize) })
  await s.json('POST', `/api/uploads/${up.uploadId}/complete`, {}).catch((e) => console.log(String(e)))
}
const out = {}
for (const [name, files, target, vibe, words] of [
  ['plain', photos.slice(0, 14), 10, 'energetic'],
  ['handmade', photos.slice(4, 18), 10, 'natural', 'a handmade reel'],
]) {
  const p = await s.json('POST', '/api/projects', { name })
  await s.json('POST', `/api/projects/${p.id}/make`, { options: { target, vibe, by: 'ai', music: { start: 'drop', beatSync: true } }, clips: files.map(() => ({})) })
  for (const [i, f] of files.entries()) await send(f, p.id, i)
  let state
  for (let i = 0; i < 600; i++) { const o = await s.json('GET', `/api/projects/${p.id}/make/outcome`).catch(() => undefined); state = o?.state ?? o?.status; if (o?.result || /ready|failed/.test(state ?? '')) break; await sleep(1000) }
  if (words) {
    const { browser, page } = await phone(s.token)
    await page.goto(`${BASE}/p/${p.id}`)
    await sleep(6000)
    if (!(await page.getByTestId('reel-chat').isVisible())) await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="ai"]').click()
    await page.getByTestId('chat-input').fill(words)
    await page.getByTestId('chat-send').click()
    await sleep(45000)
    await page.screenshot({ path: `${HERE}/${name}.png` })
    await browser.close()
  }
  for (let i = 0; i < 300; i++) { const r = await s.json('GET', '/api/jobs?active=true'); const j = (r.jobs ?? r).filter((x) => x.status === 'queued' || x.status === 'running'); if (!j.length) break; await sleep(1000) }
  const got = await s.json('GET', `/api/projects/${p.id}`), proj = got.project ?? got
  out[name] = p.id
  console.log(name, p.id, state, proj.tracks.map((t) => `${t.kind}:${t.clips.length}`).join(' '), 'song', proj.tracks.filter((t) => t.kind === 'audio').map((t) => t.clips[0]?.assetId).join())
}
writeFileSync(HERE + '/reels.json', JSON.stringify(out))
s.stop()
process.exit(0)
