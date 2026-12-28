// Two versions of a look, played in turns on a phone profile, and saved in turns.
// node play.mjs <app new> <data> <photos> <out> - <app old> <web new> <web old> <cases.json> <rounds> <saves>
// The same photos are planned by the core of each version; each plan is played by the player of its version.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const { startServer, J, B, pairing, pick, upload, make, ready, until } = await import('./make.mjs')
const [app, data, photosDir, out, , oldApp, webNew, webOld, casesFile, rounds = '10', saves = '0'] =
  process.argv.slice(2)
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const cases = read(casesFile).cases
const { chromium } = createRequire(path.join(app, 'apps/web/package.json'))('@playwright/test')
const core = async (dir) => import(pathToFileURL(path.join(dir, 'packages/core/src/index.ts')).href)
const cores = { old: await core(oldApp), new: await core(app) }
// Both players lie side by side in the served folder; a run gets the start page of its own.
const web = path.join(out, 'web')
fs.mkdirSync(web, { recursive: true })
for (const d of [webOld, webNew]) fs.cpSync(d, web, { recursive: true })
const use = (who) => {
  for (const f of ['index.html', 'index.html.br', 'index.html.gz']) {
    const from = path.join(who === 'old' ? webOld : webNew, f)
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(web, f))
    else fs.rmSync(path.join(web, f), { force: true })
  }
}
use('old')
const keep = path.join(data, 'play-reels.json')
const plan = (which, c, assets, audio) => {
  const k = cores[which]
  const SEC = 1e6
  const target = c.target * SEC
  const parts = k.reelOfParts(
    Object.values(assets).map((a) => ({ assetId: a.id, start: 0, end: 2 * SEC })),
    assets,
  )
  const style = 'aesthetic'
  // The heaviest mix: one that has the look wanted.
  const has = (x) => !c.want || which === 'old' || (made(x)?.creative.signature?.mix ?? []).some((p) => p.look === c.want)
  const id = (which === 'old' && c.oldIdea) || c.idea
  const beats = Array.from({ length: 200 }, (_, i) => i * 500_000)
  const energy = beats.map((_, i) => (i % 32 < 12 ? 0.35 : i % 32 < 16 ? 0.55 : 0.9))
  const made = (concept) => {
    const text = c.title ?? k.titleOf(parts.reel, concept.shots.map((s) => s.assetId), 'whole')
    return k.applyConcept(
    {
      moments: parts.moments,
      music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
      ...(text ? { hookText: { text, onOpening: true } } : {}),
      creative: { style, seed: concept.seed ?? 1, target, energy, ending: false },
    },
    concept,
    parts.reel,
    parts.assets,
    )
  }
  let done
  for (let seed = 1; seed < 40 && !done; seed++) {
    const x = k.makeConcepts(parts.reel, { target, style, seed, paper: { torn: 0, cut: 0 } }).find((y) => y.id === id)
    if (x && has(x)) done = made(x)
  }
  if (!done) throw new Error(`${c.name}: no ${id}`)
  console.log(which, id, JSON.stringify(done.creative.signature))
  const p = k.createProject({ name: c.name })
  const moments = done.moments.map((m) => ({ ...m, assetId: parts.assetOf(m.assetId) }))
  k.assembleAutoEdit(p, { ...done, moments }, assets)
  k.meetGoal(p, { seconds: c.target, atMost: false }, assets)
  p.tracks.push(...audio)
  return p
}
const srv = await startServer({ REELFORGE_WEB_DIST: web })
const med = (l) => {
  const s = [...l].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}
try {
  await pairing()
  const had = fs.existsSync(keep) ? read(keep) : {}
  const runs = []
  for (const c of cases) {
    if (!had[c.name]) {
      const photos = pick(c)
      const { id } = await J('POST', '/api/projects', { name: c.name })
      const options = { target: c.target, vibe: 'natural', by: 'ai', music: { start: 'drop', beatSync: true } }
      await make(id, options, photos.map(() => ({})))
      for (const [slot, p] of photos.entries())
        await upload(id, slot, path.join(photosDir, p.id + '.jpg'), 'image/jpeg', '2026:12:27')
      await ready(id)
      had[c.name] = id
      fs.writeFileSync(keep, JSON.stringify(had))
    }
    const all = await J('GET', '/api/assets')
    const made = await J('GET', '/api/projects/' + had[c.name])
    const plain = (x) => /^paper-(.+)-(?:t\d+|c\d+-\d+)$/.exec(x ?? '')?.[1] ?? x
    const ids = new Set(made.tracks.flatMap((t) => t.clips.map((x) => plain(x.assetId))))
    const assets = Object.fromEntries(
      all.filter((a) => a.kind === 'image' && !a.paper && ids.has(a.id)).map((a) => [a.id, a]),
    )
    console.log(c.name, Object.keys(assets).length, 'photos')
    for (const who of ['old', 'new']) {
      const p = plan(who, c, assets, made.tracks.filter((t) => t.kind === 'audio'))
      const shown = new Set(p.tracks.flatMap((t) => t.clips.map((x) => x.assetId)))
      const lost = Object.keys(assets).filter((x) => !shown.has(x)).length
      const e = await J('POST', '/api/projects', { name: `${who} ${c.name}` })
      const { revision, ...rest } = e
      const project = { ...p, id: e.id, name: e.name, createdAt: rest.createdAt, updatedAt: rest.updatedAt }
      await J('PUT', `/api/projects/${e.id}`, { project, expectedRevision: revision, deviceId: 'rig' })
      const over = p.tracks.filter((t) => t.kind === 'overlay').flatMap((t) => t.clips)
      console.log(' ', who, 'photos lost', lost, 'layers in all', over.length)
      runs.push({ c, who, id: e.id })
    }
  }
  const res = []
  if (+rounds) {
    const args = (process.env.GL ?? '--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader').split(' ')
    const b = await chromium.launch({
      channel: 'chromium',
      args: [...args, '--ignore-certificate-errors', '--autoplay-policy=no-user-gesture-required'],
    })
    const one = async ({ c, who, id }) => {
      use(who)
      const ctx = await b.newContext({
        viewport: { width: 440, height: 956 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        serviceWorkers: 'block',
      })
      const own = await (
        await ctx.request.post(B + '/api/pair', { data: { code: '246810', deviceName: 'rig' } })
      ).json()
      await ctx.addInitScript((s) => {
        localStorage.setItem('rf.token', s.token)
        localStorage.setItem('rf.deviceId', s.deviceId)
        const R = (globalThis.__rec = { on: false, f: [] })
        const raf = globalThis.requestAnimationFrame.bind(globalThis)
        globalThis.requestAnimationFrame = (cb) =>
          raf((now) => {
            const before = globalThis.__rfPreviewStats?.framesComposited
            const t = performance.now()
            cb(now)
            const cost = performance.now() - t
            const z = globalThis.__rfPreviewStats
            if (R.on && z && z.framesComposited !== before)
              R.f.push([now, z.time / 1e6, cost, z.waiting ? 1 : 0, z.qualityLevel, z.drawCalls])
          })
      }, own)
      const page = await ctx.newPage()
      const cdp = await ctx.newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: +(process.env.RATE ?? 4) })
      await page.goto(`${B}/p/${id}`)
      const play = page.getByTestId('play-toggle')
      await play.waitFor({ timeout: 60_000 })
      await page.waitForFunction(() => globalThis.__rfPreviewStats?.frameExact, null, { timeout: 60_000 })
      await page.waitForTimeout(5000)
      await cdp.send('Performance.enable')
      const busy = async () =>
        (await cdp.send('Performance.getMetrics')).metrics.find((x) => x.name === 'TaskDuration').value
      const load = () => os.cpus().reduce((n, x) => [n[0] + x.times.idle, n[1] + Object.values(x.times).reduce((p, q) => p + q)], [0, 0])
      const [b0, l0] = [await busy(), load()]
      await page.evaluate(() => void (globalThis.__rec.on = true))
      await play.click()
      await page.waitForFunction(
        (end) => globalThis.__rfPreviewStats.time >= end,
        c.target * 1e6 - 80_000,
        { timeout: c.target * 1000 + 60_000, polling: 100 },
      )
      const f = await page.evaluate(() => globalThis.__rec.f)
      const [b1, l1] = [await busy(), load()]
      await ctx.close()
      const run = f.filter((x) => x[1] > 0.02 && x[1] < c.target - 0.05)
      const gaps = run.slice(1).flatMap((x, i) => (x[3] || run[i][3] ? [] : [x[0] - run[i][0]]))
      const sum = (l) => l.reduce((p, q) => p + q, 0)
      const r = {
        name: c.name,
        who,
        fps: (1000 * gaps.length) / sum(gaps),
        worst: Math.max(...gaps),
        o50: gaps.filter((g) => g > 50).length,
        o100: gaps.filter((g) => g > 100).length,
        render: sum(run.map((x) => x[2])) / run.length,
        draws: sum(run.map((x) => x[5])) / run.length,
        busy: (1000 * (b1 - b0)) / c.target / 10,
        laptop: 100 * (1 - (l1[0] - l0[0]) / (l1[1] - l0[1])),
        quality: Math.max(...run.map((x) => x[4])),
      }
      res.push(r)
      console.log(JSON.stringify(r, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v)))
      fs.writeFileSync(path.join(out, 'play.json'), JSON.stringify(res))
    }
    const names = cases.map((c) => c.name)
    await one(runs[0]) // Everything is cold at the first one.
    res.length = 0
    for (let round = 0; round < +rounds; round++)
      for (const n of names) {
        const two = runs.filter((r) => r.c.name === n)
        for (const r of round % 2 ? two.toReversed() : two) await one(r)
      }
    await b.close()
    for (const n of names) {
      const of = (who, k) => res.filter((x) => x.name === n && x.who === who).map((x) => x[k])
      for (const k of ['fps', 'o50', 'o100', 'worst', 'render', 'draws', 'busy', 'laptop']) {
        const [a, z] = [med(of('old', k)), med(of('new', k))]
        console.log(`${n} ${k}: old ${a.toFixed(2)} new ${z.toFixed(2)} (${((100 * (z - a)) / (a || 1)).toFixed(1)} %)`,
          `old [${of('old', k).map((x) => x.toFixed(1)).join(' ')}] new [${of('new', k).map((x) => x.toFixed(1)).join(' ')}]`)
      }
    }
  }
  const took = {}
  for (let k = 0; k < +saves; k++)
    for (const r of k % 2 ? runs.toReversed() : runs) {
      const t0 = Date.now()
      const settings = { resolution: '1080p', fps: 60, quality: 'standard', encoder: process.env.ENCODER ?? 'cpu' }
      const job = await J('POST', '/api/jobs', { kind: 'export', projectId: r.id, payload: { projectId: r.id, settings } })
      await until('saving', 1_500_000, async () => {
        const j = await J('GET', '/api/jobs/' + job.id)
        if (['failed', 'cancelled'].includes(j.status)) throw new Error('saving failed: ' + j.error)
        return j.status === 'done'
      })
      const key = `${r.c.name} ${r.who}`
      ;(took[key] ??= []).push((Date.now() - t0) / 1000)
      if (!k) {
        const film = await fetch(`${B}/api/exports/${job.id}/file`, { headers: { authorization: 'Bearer ' + (await pairing()).token } })
        fs.writeFileSync(path.join(out, `${r.c.name}-${r.who}.mp4`), Buffer.from(await film.arrayBuffer()))
      }
    }
  for (const [k, l] of Object.entries(took)) console.log('saved', k, l.map((x) => x.toFixed(1)).join(' '), 'median', med(l).toFixed(1), 's')
  fs.writeFileSync(path.join(out, 'saves.json'), JSON.stringify(took))
} finally {
  srv.kill()
}
process.exit(0)
