// The editor's preview at five moments of every reel: node preview.mjs <app> <data> <photos> <out> - <web dist>
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
const { startServer, pairing } = await import('./make.mjs')
const [app, , , out, , web] = process.argv.slice(2)
const { chromium } = createRequire(path.join(app, 'apps/web/package.json'))('@playwright/test')
const rows = fs
  .readdirSync(out)
  .filter((f) => /^reels-\d+\.json$/.test(f))
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')))
const srv = await startServer({ REELFORGE_WEB_DIST: web })
const b = await chromium.launch({
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-certificate-errors',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
try {
  const s = await pairing()
  if (!rows.length) throw new Error('No export results to inspect')
  for (const r of rows) {
    const file = path.join(out, r.name, 'project.json')
    if (r.error || !fs.existsSync(file) || !fs.existsSync(path.join(out, r.name, 'film.mp4'))) {
      console.error(r.name, r.error ?? 'missing project or film')
      process.exitCode = 1
      continue
    }
    if (r.case.words === 'infinite zoom' && r.idea !== 'zoom') {
      console.error(r.name, 'expected zoom, got', r.idea)
      process.exitCode = 1
    }
    // Only the first of two timed exports needs a preview check.
    if (r.case.large && r.name.endsWith('-2')) continue
    const p = JSON.parse(fs.readFileSync(file, 'utf8'))
    const c = await b.newContext({
      baseURL: 'https://localhost:19443',
      ignoreHTTPSErrors: true,
      viewport: { width: 440, height: 956 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
    })
    await c.addInitScript(
      ([t, d]) => {
        localStorage.setItem('rf.token', t)
        localStorage.setItem('rf.deviceId', d)
        localStorage.setItem('rf.editorMode', 'pro')
      },
      [s.token, s.deviceId],
    )
    // Pictures are asked for by the browser itself, which shows the token as a cookie.
    await c.addCookies([
      {
        name: 'rf_token',
        value: s.token,
        domain: 'localhost',
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ])
    const page = await c.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)))
    const heard = []
    page.on(
      'console',
      (m) => ['error', 'warning'].includes(m.type()) && heard.push(m.text().slice(0, 300)),
    )
    page.on('requestfailed', (q) =>
      heard.push(`failed ${q.url().slice(-90)} ${q.failure()?.errorText}`),
    )
    page.on(
      'response',
      (q) => q.status() >= 400 && heard.push(`${q.status()} ${q.url().slice(-90)}`),
    )
    const shots = []
    try {
      await page.goto('/p/' + p.id)
      const canvas = page.getByTestId('preview-canvas')
      await canvas.waitFor({ timeout: 60_000 })
      const end = Math.max(
        ...p.tracks
          .filter((t) => t.kind === 'main')
          .flatMap((t) => t.clips.map((x) => x.start + x.duration)),
      )
      const edges = p.tracks.flatMap((t) => t.clips.flatMap((x) => [x.start, x.start + x.duration]))
      for (const part of [0.08, 0.3, 0.5, 0.7, 0.92]) {
        // Not beside a cut: one frame more or less is another picture there.
        let at = Math.round(((part * end) / 1e6) * 10) * 100_000
        for (let k = 0; k < 20 && edges.some((e) => Math.abs(e - at) < 120_000); k++) at += 100_000
        if (at >= end) at = Math.round((part * end) / 1e5) * 1e5
        await page.keyboard.press('Home')
        for (let k = 0; k < Math.floor(at / 1e6); k++) await page.keyboard.press('Shift+ArrowRight')
        const fps = p.settings?.fps ?? 30
        for (let k = 0; k < Math.round(((at % 1e6) / 1e6) * fps); k++)
          await page.keyboard.press('ArrowRight')
        const ok = await page
          .waitForFunction(
            (t) => {
              const x = globalThis.__rfPreviewStats
              return x?.frameExact && Math.abs(x.time - t) < 60_000
            },
            at,
            { timeout: 40_000 },
          )
          .then(
            () => true,
            () => false,
          )
        await page.waitForTimeout(400)
        const st = await page.evaluate(() => {
          const x = globalThis.__rfPreviewStats
          return x && { time: x.time, exact: x.frameExact }
        })
        const f = path.join(out, r.name, `preview-${shots.length}.png`)
        await canvas.screenshot({ path: f })
        if (!ok) {
          // It does not come: say why, and do not wait for the other moments as well.
          const all = await page.evaluate(
            () => globalThis.__rfPreviewStats && { ...globalThis.__rfPreviewStats },
          )
          console.log(
            r.name,
            'not ready',
            JSON.stringify(all),
            [...new Set(heard)].slice(0, 12).join('\n   '),
          )
          await page.screenshot({ path: path.join(out, r.name, 'preview-page.png') })
        }
        shots.push({ at: st?.time ?? at, wanted: at, ok, file: f })
        if (!ok) break
      }
    } catch (e) {
      errors.push(String(e).slice(0, 300))
    }
    if (errors.length || shots.length !== 5 || shots.some((shot) => !shot.ok)) process.exitCode = 1
    fs.writeFileSync(path.join(out, r.name, 'preview.json'), JSON.stringify({ shots, errors }))
    console.log(
      r.name,
      shots.map((x) => `${(x.at / 1e6).toFixed(2)}${x.ok ? '' : '!'}`).join(' '),
      errors.join(' | '),
    )
    await c.close()
  }
} finally {
  await b.close()
  srv.kill()
}
