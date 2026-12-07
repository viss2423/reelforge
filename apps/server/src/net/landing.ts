/**
 * Plain-HTTP server (port 8080): the first thing a phone opens. It serves only
 *   - a mobile-friendly pairing landing page (install the local CA, then open the app) with
 *     the steps for the visiting platform open first and a live "is it trusted yet" check,
 *   - the CA certificate at /ca.crt and the check's script at /landing.js,
 * and permanently redirects (308) everything else to HTTPS.
 */
import { isIP } from 'node:net'
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from 'fastify'
import QRCode from 'qrcode'
import type { AppLogger } from '../logger.ts'
import { securityHeaders } from '../http/security.ts'

export interface LandingDeps {
  httpsPort: number
  /** DER-encoded CA certificate (read on each request: it may be re-created). */
  caDer: () => Buffer
  /** Host to use when the request's Host header is unusable. */
  fallbackHost: () => string
  log: AppLogger
}

const HOST_RE =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The host part of the request (validated), used to build the HTTPS URL. */
export const requestHost = (req: FastifyRequest, fallback: string): string => {
  const raw = req.headers.host ?? ''
  const host = raw.startsWith('[') ? raw.slice(1, raw.indexOf(']')) : raw.split(':')[0]!
  if (isIP(host) === 4 || HOST_RE.test(host)) return host.toLowerCase()
  if (isIP(host) === 6) return `[${host}]`
  return fallback
}

const httpsBase = (host: string, port: number): string =>
  `https://${host}${port === 443 ? '' : `:${port}`}`

export type LandingPlatform = 'android' | 'ios' | 'other'

/** Which certificate steps to put first and open (from the User-Agent). Pure. */
export const landingPlatform = (userAgent: string | undefined): LandingPlatform =>
  !userAgent
    ? 'other'
    : /Android/i.test(userAgent)
      ? 'android'
      : /iPhone|iPad|iPod/i.test(userAgent)
        ? 'ios'
        : 'other'

/**
 * Checks, from this plain-HTTP page, whether the device already trusts the HTTPS app: a CORS
 * fetch to `/api/cert-check` only succeeds over a TLS connection the browser accepts. Served
 * as a file (`/landing.js`): the page's CSP allows no inline script.
 */
export const LANDING_SCRIPT = `(function () {
  var el = document.getElementById('cert-status')
  if (!el || typeof fetch !== 'function') return
  var url = el.getAttribute('data-check')
  var busy = false
  function set(state, text) {
    el.setAttribute('data-state', state)
    el.textContent = text
  }
  function check() {
    if (busy) return
    busy = true
    set('pending', 'Checking whether this device trusts ReelForge...')
    var ctl = typeof AbortController === 'function' ? new AbortController() : null
    var timer = setTimeout(function () { if (ctl) ctl.abort() }, 8000)
    fetch(url, { mode: 'cors', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function () {
        set('ok', 'Done: this device trusts ReelForge. Go on with step 2.')
      })
      .catch(function () {
        set('bad', 'Not trusted yet: this device cannot open the secure app address. Install the certificate (steps above), then come back to this page.')
      })
      .then(function () {
        clearTimeout(timer)
        busy = false
      })
  }
  check()
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') check()
  })
  var again = document.getElementById('cert-recheck')
  if (again) again.addEventListener('click', check)
})()
`

const ANDROID_STEPS = `<ol>
<li>Tap <b>Download certificate</b> above.</li>
<li>Open <b>Settings</b> and search for <b>CA certificate</b>. Or: Security &amp; privacy → More security settings → Encryption &amp; credentials → <b>Install a certificate</b> → <b>CA certificate</b>. Samsung: Security and privacy → More security settings → Install from device storage → <b>CA certificate</b>.</li>
<li>Tap <b>Install anyway</b> and pick <b>reelforge-ca.crt</b> from Downloads. It must be <b>CA certificate</b>, not “VPN &amp; app user” or “Wi-Fi”. Android asks for a screen lock if the phone has none.</li>
<li>Come back to this page: the check below turns green. Still red? Close Chrome from Recent apps and open this page again.</li>
</ol>
<p class="muted">Use Chrome: Firefox ignores certificates you install.</p>`

const IOS_STEPS = `<ol>
<li>Open this page in <b>Safari</b> and tap <b>Download certificate</b> → <b>Allow</b>.</li>
<li>Settings → <b>Profile Downloaded</b> → <b>Install</b>.</li>
<li>Settings → General → About → <b>Certificate Trust Settings</b> → turn on <b>ReelForge Local CA</b>.</li>
</ol>`

const DESKTOP_STEPS = `<ol>
<li>Windows: open the file → Install Certificate → Local Machine → <b>Trusted Root Certification Authorities</b>.</li>
<li>macOS: open the file → Keychain Access → double-click it → Trust → <b>Always Trust</b>.</li>
</ol>`

/** Server-rendered landing page. Pure (tested). */
export const landingPage = (opts: {
  appUrl: string
  qrSvg: string
  /** HTTPS URL the trust check fetches (omitted: no live check). */
  checkUrl?: string
  platform?: LandingPlatform
}): string => {
  const url = escapeHtml(opts.appUrl)
  const platform = opts.platform ?? 'other'
  const guides: Array<[LandingPlatform, string, string]> = [
    ['android', 'Android', ANDROID_STEPS],
    ['ios', 'iPhone / iPad', IOS_STEPS],
    ['other', 'Windows / macOS', DESKTOP_STEPS],
  ]
  // This device's steps first (and open on phones); the others collapsed below.
  const ordered = [
    ...guides.filter(([p]) => p === platform),
    ...guides.filter(([p]) => p !== platform),
  ]
  const details = ordered
    .map(
      ([p, title, steps]) =>
        `<details${p === platform && p !== 'other' ? ' open' : ''} data-platform="${p}"><summary>${title}</summary>${steps}</details>`,
    )
    .join('\n')
  const status = opts.checkUrl
    ? `<p id="cert-status" class="status" role="status" data-state="pending" data-check="${escapeHtml(opts.checkUrl)}">Install the certificate, then come back to this page.</p>
<button type="button" id="cert-recheck" class="btn alt">Check again</button>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Connect to ReelForge</title>
<style>
:root{--bg:#0e0e10;--card:#17171a;--fg:#f2f2f3;--muted:#a0a0a8;--accent:#ffb224;--on-accent:#1a1200;--line:#2c2c31;--bad:#ff6b6b;--ok:#3ecf8e}
@media (prefers-color-scheme:light){:root{--bg:#f7f7f8;--card:#fff;--fg:#111113;--muted:#5c5c66;--line:#e2e2e6;--bad:#c62828;--ok:#1b7f4c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:max(16px,env(safe-area-inset-top)) 16px 32px}
main{max-width:34rem;margin:0 auto}h1{font-size:1.6rem;margin:.5rem 0 1rem}h2{font-size:1.05rem;margin:0 0 .5rem}
section{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
section.must{border:2px solid var(--accent)}
.btn{display:block;width:100%;text-align:center;background:var(--accent);color:var(--on-accent);text-decoration:none;font:inherit;font-weight:600;padding:14px;border:0;border-radius:10px;margin:12px 0 4px;cursor:pointer}
.btn.alt{background:transparent;color:var(--fg);border:1px solid var(--line)}
ol{padding-left:1.2rem;margin:.25rem 0}li{margin:.35rem 0}small,.muted{color:var(--muted)}
details{margin-top:.5rem}summary{cursor:pointer;font-weight:600;padding:.25rem 0}
.warn{font-weight:600}
.status{margin:12px 0 0;padding:10px 12px;border-radius:10px;border:1px solid var(--line);font-weight:600}
.status[data-state=ok]{border-color:var(--ok);color:var(--ok)}
.status[data-state=bad]{border-color:var(--bad);color:var(--bad)}
.qr{display:flex;justify-content:center;background:#fff;border-radius:12px;padding:12px;max-width:240px;margin:8px auto}
.qr svg{width:100%;height:auto}code{word-break:break-all}
</style>
</head>
<body>
<main>
<h1>Connect to ReelForge</h1>
<section class="must">
<h2>1 · Trust this computer (once per device)</h2>
<p class="warn">Do this first. Without it the app only half works: uploads, live updates and installing the app fail.</p>
<p class="muted">ReelForge uses a private certificate made on this computer. If the browser says “Your connection is not private”, don't tap Proceed: install the certificate instead.</p>
<a class="btn alt" href="/ca.crt" download="reelforge-ca.crt">Download certificate</a>
${details}
${status}
</section>
<section>
<h2>2 · Open the app</h2>
<a class="btn" href="${url}">Open ReelForge</a>
<p><small>Then install it (Android: Chrome menu → Install app; iPhone: Share → Add to Home Screen). Install from this one address only. Address: <code>${url}</code></small></p>
<div class="qr" role="img" aria-label="QR code for ${url}">${opts.qrSvg}</div>
</section>
</main>
${opts.checkUrl ? '<script src="/landing.js"></script>' : ''}
</body>
</html>`
}

/** CSP of the landing page: as strict as the app's, plus the trust check's HTTPS origin. */
export const landingCsp = (httpsOrigin: string): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ${httpsOrigin}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')

/** Builds the plain-HTTP landing/redirect app. */
export const buildLandingApp = (deps: LandingDeps): FastifyInstance => {
  const app = Fastify({
    loggerInstance: deps.log,
    logController: new LogController({ disableRequestLogging: true }),
  }) as unknown as FastifyInstance
  const headers = Object.entries(securityHeaders(false))

  app.addHook('onRequest', async (_req, reply) => {
    for (const [k, v] of headers) reply.header(k, v)
  })

  const page = async (req: FastifyRequest, base: string): Promise<string> => {
    const code = (req.query as { code?: string }).code
    const appUrl = `${base}/${code && /^\d{6}$/.test(code) ? `pair?code=${code}` : ''}`
    const qrSvg = await QRCode.toString(appUrl, {
      type: 'svg',
      margin: 0,
      errorCorrectionLevel: 'M',
    })
    return landingPage({
      appUrl,
      qrSvg,
      checkUrl: `${base}/api/cert-check`,
      platform: landingPlatform(req.headers['user-agent']),
    })
  }
  for (const route of ['/', '/pair', '/setup'])
    app.get(route, async (req, reply) => {
      const base = httpsBase(requestHost(req, deps.fallbackHost()), deps.httpsPort)
      return reply
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .header('content-security-policy', landingCsp(base))
        .send(await page(req, base))
    })

  app.get('/landing.js', async (_req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', 'no-cache')
      .send(LANDING_SCRIPT),
  )

  app.get('/ca.crt', async (_req, reply) =>
    reply
      .type('application/x-x509-ca-cert')
      .header('content-disposition', 'attachment; filename="reelforge-ca.crt"')
      .header('cache-control', 'no-cache')
      .send(deps.caDer()),
  )

  app.setNotFoundHandler(async (req, reply) => {
    const host = requestHost(req, deps.fallbackHost())
    return reply.redirect(`${httpsBase(host, deps.httpsPort)}${req.url}`, 308)
  })
  return app
}
