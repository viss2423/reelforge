/**
 * Connection check: tests, from this device, everything the app needs from the link to the
 * host, and says in plain words what is wrong and exactly how to fix it.
 *
 * Checks (in order): secure page, the host answering (median latency of a few pings),
 * pairing, certificate trust, the offline app (service worker), live updates (WebSocket),
 * which address this app points to, app version against the host's, the network path
 * (LAN / Tailscale direct / relayed, as the host's Tailscale reports it) and, optionally,
 * upload and download speed.
 *
 * Pure over `CheckEnv` (the browser implementation is app/connectionEnv.ts) so every
 * verdict is unit-tested.
 */
import type { Diagnostics } from '@/api/host.ts'

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip'

export type CheckId =
  | 'secure'
  | 'api'
  | 'paired'
  | 'certificate'
  | 'offline'
  | 'live'
  | 'address'
  | 'version'
  | 'path'
  | 'upload'
  | 'download'

export interface CheckFix {
  steps: string[]
  link?: { label: string; href: string }
}

export interface CheckResult {
  id: CheckId
  title: string
  status: CheckStatus
  summary: string
  fix?: CheckFix
}

export interface ServiceWorkerState {
  /** The browser offers service workers here (secure context, production build). */
  supported: boolean
  registered: boolean
  /** The page is served by the worker (it works offline). */
  controlling: boolean
  /** Registration error of this page load. */
  error?: string | undefined
}

export interface Transfer {
  bytes: number
  ms: number
}

/** Everything the check needs from the browser and the host. */
export interface CheckEnv {
  /** `location.origin` of this app. */
  origin: string
  hostname: string
  secure: boolean
  userAgent: string
  appBuild: string
  serviceWorker(): Promise<ServiceWorkerState>
  /** One `/api/health` round trip; rejects with an error carrying `status` (0 = no answer). */
  health(): Promise<{ httpPort?: number | undefined }>
  diagnostics(): Promise<Diagnostics>
  /** Opens the event socket and waits for the host's greeting. */
  socket(timeoutMs: number): Promise<void>
  upload(bytes: number): Promise<Transfer>
  download(bytes: number): Promise<Transfer>
  /** The install address the host last named (remembered from an earlier check). */
  knownUrl(): string | null
  rememberUrl(url: string): void
  /** Monotonic milliseconds. */
  now(): number
}

export interface CheckOptions {
  /** Also measure upload and download speed (a few MB at most). */
  speed?: boolean
  /** Health pings for the latency median. */
  pings?: number
  /** Called with all results so far after each step (for live UI). */
  onUpdate?: (results: CheckResult[]) => void
}

export interface CheckReport {
  results: CheckResult[]
  startedAt: string
  origin: string
  appBuild: string
  userAgent: string
  latencyMs?: number
}

export type Platform = 'android' | 'ios' | 'desktop'

export const platformOf = (ua: string): Platform =>
  /Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) ? 'ios' : 'desktop'

/** The plain-HTTP pairing page with the certificate download. */
export const pairPageUrl = (hostname: string, httpPort = 8080): string =>
  `http://${hostname}${httpPort === 80 ? '' : `:${httpPort}`}/`

/** How to make this device trust the host's certificate (the README's "Pair a phone"). */
export const certificateFix = (platform: Platform, pairPage: string): CheckFix => {
  const link = { label: 'Open the pairing page', href: pairPage }
  if (platform === 'android')
    return {
      steps: [
        `In Chrome on this phone, open ${pairPage} and tap Download certificate.`,
        'Open Settings and search for "CA certificate" (or Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate). Samsung: Security and privacy → More security settings → Install from device storage → CA certificate.',
        'Tap Install anyway and pick reelforge-ca.crt. It must be "CA certificate", not "VPN & app user" or "Wi-Fi".',
        'Close Chrome from Recent apps, open ReelForge again and run this check.',
      ],
      link,
    }
  if (platform === 'ios')
    return {
      steps: [
        `In Safari, open ${pairPage} and tap Download certificate → Allow.`,
        'Settings → Profile Downloaded → Install.',
        'Settings → General → About → Certificate Trust Settings → turn on ReelForge Local CA.',
        'Open ReelForge again and run this check.',
      ],
      link,
    }
  return {
    steps: [
      `Open ${pairPage} and download the certificate.`,
      'Windows: open the file → Install Certificate → Local Machine → Trusted Root Certification Authorities. macOS: open it in Keychain Access → Trust → Always Trust.',
      'Restart the browser and run this check again.',
    ],
    link,
  }
}

const statusOf = (err: unknown): number =>
  typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
    ? err.status
    : 0

const median = (xs: readonly number[]): number => {
  const s = xs.toSorted((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

const isTailnetName = (url: string): boolean => /\.ts\.net(?::\d+)?\/?$/i.test(url)

/** Megabits per second, one decimal. */
const mbps = (t: Transfer, rttMs: number): number => {
  // Small probes are dominated by the round trip: take it out (never below half the time).
  const ms = Math.max(t.ms - rttMs, t.ms / 2, 1)
  return Math.round(((t.bytes * 8) / ms / 1000) * 10) / 10
}

const minutes = (bytes: number, mbit: number): string => {
  const s = (bytes * 8) / (mbit * 1e6)
  if (s < 90) return `about ${Math.max(1, Math.round(s))} s`
  return `about ${Math.round(s / 60)} min`
}

/** A 1-minute 4K phone clip (~60 Mb/s). */
const CLIP_4K_MINUTE = 450e6

export const runConnectionCheck = async (
  env: CheckEnv,
  opts: CheckOptions = {},
): Promise<CheckReport> => {
  const results: CheckResult[] = []
  const report: CheckReport = {
    results,
    startedAt: new Date().toISOString(),
    origin: env.origin,
    appBuild: env.appBuild,
    userAgent: env.userAgent,
  }
  const add = (r: CheckResult) => {
    results.push(r)
    opts.onUpdate?.([...results])
  }
  const platform = platformOf(env.userAgent)
  let pairPage = pairPageUrl(env.hostname)

  /* -------------------------------------------------------------- secure page */
  if (env.secure)
    add({ id: 'secure', title: 'Secure connection', status: 'ok', summary: 'Opened over https.' })
  else
    add({
      id: 'secure',
      title: 'Secure connection',
      status: 'fail',
      summary: `This page was opened over plain http (${env.origin}). Installing the app, working offline and copying need https.`,
      fix: {
        steps: [
          ...certificateFix(platform, pairPage).steps.slice(0, -1),
          `Then open the app from its https address (https://${env.hostname}:8443) and run this check again.`,
        ],
        link: { label: 'Open the pairing page', href: pairPage },
      },
    })

  /* -------------------------------------------------------------- host answers */
  const pings: number[] = []
  let apiError: unknown
  for (let i = 0; i < (opts.pings ?? 5); i++) {
    const t0 = env.now()
    try {
      const health = await env.health()
      pings.push(env.now() - t0)
      if (health.httpPort) pairPage = pairPageUrl(env.hostname, health.httpPort)
    } catch (err) {
      apiError = err
      break
    }
  }
  const apiOk = apiError === undefined && pings.length > 0
  const rtt = apiOk ? Math.round(median(pings)) : 0
  if (apiOk) report.latencyMs = rtt
  const certSteps = certificateFix(platform, pairPage)
  if (apiOk) {
    const slow = rtt >= 250
    add({
      id: 'api',
      title: 'Reaches your computer',
      status: slow ? 'warn' : 'ok',
      summary: slow
        ? `Answers, but slowly: ${rtt} ms per request (median of ${pings.length}). Screens load and save more slowly.`
        : `Answers in ${rtt} ms (median of ${pings.length}).`,
      ...(slow
        ? {
            fix: {
              steps: [
                'See "Network path" below: a relayed Tailscale connection is the usual cause.',
                'At home, use the same Wi-Fi as the computer.',
              ],
            },
          }
        : {}),
    })
  } else {
    const status = statusOf(apiError)
    add({
      id: 'api',
      title: 'Reaches your computer',
      status: 'fail',
      summary:
        status === 0
          ? `No answer from ${env.origin}.`
          : `Your computer answered with an error (${status}).`,
      fix: {
        steps:
          status === 0
            ? [
                'Check that the computer is on and ReelForge is running on it.',
                'At home: this device on the same Wi-Fi as the computer. Away: Tailscale switched on, on both.',
                "If this device never installed ReelForge's certificate, do that first (see Certificate below).",
              ]
            : ['Wait a minute (the computer may be updating) and run the check again.'],
      },
    })
  }

  /* -------------------------------------------------------------- host's view */
  let diag: Diagnostics | undefined
  let diagStatus = 0
  if (apiOk) {
    try {
      diag = await env.diagnostics()
      if (diag.url) env.rememberUrl(diag.url)
      add({
        id: 'paired',
        title: 'Paired',
        status: 'ok',
        summary: `Paired as "${diag.device.name}".`,
      })
    } catch (err) {
      diagStatus = statusOf(err)
      if (diagStatus === 401)
        add({
          id: 'paired',
          title: 'Paired',
          status: 'fail',
          summary: 'This device is not paired, or it was removed on the computer.',
          fix: {
            steps: ['Pair it again with the 6-digit code shown on the computer.'],
            link: { label: 'Pair this device', href: '/pair' },
          },
        })
    }
  }

  /* -------------------------------------------------------------- certificate + offline app */
  const sw = env.secure
    ? await env.serviceWorker()
    : { supported: false, registered: false, controlling: false }
  const certError = !!sw.error && /\bSSL\b|certificate/i.test(sw.error)
  if (!env.secure)
    add({
      id: 'certificate',
      title: 'Certificate',
      status: 'skip',
      summary: 'Not used over plain http (see Secure connection).',
    })
  else if (certError)
    add({
      id: 'certificate',
      title: 'Certificate',
      status: 'fail',
      summary:
        "This device does not trust ReelForge's certificate. The browser opened the page anyway, but it blocks the offline app, installing and some connections.",
      fix: certSteps,
    })
  else if (!apiOk && statusOf(apiError) === 0)
    add({
      id: 'certificate',
      title: 'Certificate',
      status: 'warn',
      summary:
        "Can't tell without a connection. If this device never installed ReelForge's certificate, that is the most likely cause.",
      fix: certSteps,
    })
  else if (sw.registered || apiOk)
    add({
      id: 'certificate',
      title: 'Certificate',
      status: 'ok',
      summary: sw.registered ? 'Trusted by this device.' : 'The secure connection works.',
    })

  if (!sw.supported)
    add({
      id: 'offline',
      title: 'Offline app',
      status: 'skip',
      summary: env.secure
        ? 'Not available in this browser or build.'
        : 'Needs https (see Secure connection).',
    })
  else if (sw.error)
    add({
      id: 'offline',
      title: 'Offline app',
      status: 'fail',
      summary: certError
        ? 'Blocked because the certificate is not trusted (see Certificate).'
        : 'It could not be set up on this device.',
      fix: certError
        ? certSteps
        : {
            steps: [
              'Reload the app.',
              "Still failing: clear this site's data in the browser settings, then open the app again.",
            ],
          },
    })
  else if (sw.registered && sw.controlling)
    add({
      id: 'offline',
      title: 'Offline app',
      status: 'ok',
      summary: 'Ready: the app opens without a connection and can be installed.',
    })
  else
    add({
      id: 'offline',
      title: 'Offline app',
      status: 'warn',
      summary: sw.registered
        ? 'Set up; it takes over after the app is reopened.'
        : 'Not set up yet.',
      fix: { steps: ['Close the app completely and open it again (or reload the page).'] },
    })

  /* -------------------------------------------------------------- live updates */
  if (diagStatus === 401) {
    add({
      id: 'live',
      title: 'Live updates',
      status: 'skip',
      summary: 'Needs a paired device (see Paired).',
    })
  } else {
    const t0 = env.now()
    try {
      await env.socket(8_000)
      add({
        id: 'live',
        title: 'Live updates',
        status: 'ok',
        summary: `Connected in ${Math.round(env.now() - t0)} ms.`,
      })
    } catch {
      add({
        id: 'live',
        title: 'Live updates',
        status: 'fail',
        summary: apiOk
          ? "Requests work but the live connection doesn't: export progress and new clips won't appear by themselves."
          : "Can't connect (see Reaches your computer).",
        ...(apiOk
          ? {
              fix: {
                steps: [
                  'Reload the app.',
                  'Turn off any VPN or proxy other than Tailscale and try again.',
                  ...(certError ? ["Install ReelForge's certificate (see Certificate)."] : []),
                ],
              },
            }
          : {}),
      })
    }
  }

  /* -------------------------------------------------------------- address */
  const known = env.knownUrl()
  if (diag?.url) {
    const canonical = originOf(diag.url)
    if (canonical === env.origin)
      add({
        id: 'address',
        title: 'App address',
        status: 'ok',
        summary: `${env.origin}${isTailnetName(diag.url) ? ', which works at home and away' : ''}.`,
      })
    else if (isTailnetName(diag.url))
      add({
        id: 'address',
        title: 'App address',
        status: 'warn',
        summary: `This app uses ${env.origin}, which may only work at home. ${diag.url} works everywhere.`,
        fix: {
          steps: [
            `Open ${diag.url} in the browser on this device.`,
            'Install the app from there (Android: menu → Install app; iPhone: Share → Add to Home Screen).',
            'Remove the old ReelForge icon from the home screen. Each address is a separate app with its own sign-in.',
          ],
          link: { label: 'Open the address that works everywhere', href: diag.url },
        },
      })
    else add({ id: 'address', title: 'App address', status: 'ok', summary: `${env.origin}.` })
  } else if (!apiOk && known && originOf(known) !== env.origin) {
    add({
      id: 'address',
      title: 'App address',
      status: 'fail',
      summary: `This app points to ${env.origin}, which doesn't answer. Your computer was last reached at ${known}.`,
      fix: {
        steps: [
          `Open ${known} in the browser on this device.`,
          'If it works there, install the app from that address and remove this one.',
        ],
        link: { label: 'Open the last known address', href: known },
      },
    })
  } else if (!apiOk) {
    add({
      id: 'address',
      title: 'App address',
      status: 'warn',
      summary: `This app points to ${env.origin}.`,
      fix: {
        steps: [
          "If your computer's address changed: on the computer, open Settings → Remote access and scan its QR code with this device.",
        ],
      },
    })
  }

  /* -------------------------------------------------------------- version */
  if (diag) {
    const served = diag.server.webBuild?.sha
    if (!served || env.appBuild === 'dev' || served === 'dev')
      add({
        id: 'version',
        title: 'App version',
        status: 'skip',
        summary: "Can't compare (development build).",
      })
    else if (served === env.appBuild)
      add({
        id: 'version',
        title: 'App version',
        status: 'ok',
        summary: `Up to date (build ${env.appBuild.slice(0, 7)}).`,
      })
    else
      add({
        id: 'version',
        title: 'App version',
        status: 'warn',
        summary: `Your computer has a different version of the app (build ${served.slice(0, 7)}; this one is ${env.appBuild.slice(0, 7)}).`,
        fix: { steps: ['Close the app completely and open it again; tap Reload if it asks.'] },
      })
  }

  /* -------------------------------------------------------------- network path */
  const c = diag?.connection
  if (c) {
    const via = c.proxied ? ' through tailscale serve' : ''
    if (c.kind === 'this-computer')
      add({ id: 'path', title: 'Network path', status: 'ok', summary: 'This computer itself.' })
    else if (c.kind === 'lan')
      add({
        id: 'path',
        title: 'Network path',
        status: 'ok',
        summary: `Home network, directly (${c.address}).`,
      })
    else if (c.kind === 'tailscale' && c.tailscale?.state === 'relayed')
      add({
        id: 'path',
        title: 'Network path',
        status: 'warn',
        summary: `Tailscale, relayed${c.tailscale.via ? ` through ${c.tailscale.via}` : ''}${via}: slower, with limited speed.`,
        fix: {
          steps: [
            'At home: put this device on the same Wi-Fi as the computer.',
            "On the home router, enable UPnP or NAT-PMP so Tailscale can connect directly. The Tailscale app shows the computer as 'direct' when it works.",
            'Some mobile networks always relay; uploads still work, just more slowly.',
          ],
        },
      })
    else if (c.kind === 'tailscale')
      add({
        id: 'path',
        title: 'Network path',
        status: 'ok',
        summary:
          c.tailscale?.state === 'direct'
            ? `Tailscale, direct connection${via}.`
            : `Tailscale${via} (the computer did not report whether the path is direct or relayed).`,
      })
    else
      add({
        id: 'path',
        title: 'Network path',
        status: 'warn',
        summary: `Over the internet (${c.address})${via}.`,
        fix: {
          steps: [
            'Use Tailscale on both devices instead of opening router ports: it is encrypted end to end and needs no port forwarding.',
          ],
        },
      })
  }

  /* -------------------------------------------------------------- speed */
  if (opts.speed && apiOk && diagStatus !== 401) {
    try {
      let up = await env.upload(256 * 1024)
      if (up.ms < 1_500) up = await env.upload(2 * 1024 * 1024)
      const rate = mbps(up, rtt)
      add({
        id: 'upload',
        title: 'Upload speed',
        status: rate >= 5 ? 'ok' : 'warn',
        summary: `${rate} Mb/s: a 1-minute 4K clip (about 450 MB) uploads in ${minutes(CLIP_4K_MINUTE, rate)}.`,
        ...(rate >= 5
          ? {}
          : {
              fix: {
                steps: [
                  'Large clips upload slowly on this link. Uploads continue in the background and resume after a dropped connection.',
                  'For big imports, use the home Wi-Fi.',
                ],
              },
            }),
      })
    } catch {
      add({
        id: 'upload',
        title: 'Upload speed',
        status: 'fail',
        summary: 'The test upload failed: uploads from this device may not work.',
        fix: { steps: ['Run the check again. If it keeps failing, use the home Wi-Fi.'] },
      })
    }
    try {
      let down = await env.download(512 * 1024)
      if (down.ms < 1_500) down = await env.download(4 * 1024 * 1024)
      const rate = mbps(down, rtt)
      // Previews of clips not cached yet stream ~0.8 Mb/s (peaks 1.2).
      add({
        id: 'download',
        title: 'Download speed',
        status: rate >= 3 ? 'ok' : rate >= 1.2 ? 'warn' : 'fail',
        summary:
          rate >= 3
            ? `${rate} Mb/s: previews play smoothly.`
            : rate >= 1.2
              ? `${rate} Mb/s: previews of clips not opened before may pause now and then.`
              : `${rate} Mb/s: too slow for smooth previews of new clips (they play smoothly once cached).`,
      })
    } catch {
      add({
        id: 'download',
        title: 'Download speed',
        status: 'fail',
        summary: 'The test download failed.',
        fix: { steps: ['Run the check again.'] },
      })
    }
  }

  return report
}

const LABEL: Record<CheckStatus, string> = { ok: 'OK', warn: 'WARN', fail: 'FAIL', skip: 'SKIP' }

/** Plain-text report for "Copy report" (pasted into a chat or an issue). */
export const formatReport = (report: CheckReport): string => {
  const lines = [
    'ReelForge connection check',
    `Time: ${report.startedAt}`,
    `App address: ${report.origin}`,
    `App build: ${report.appBuild}`,
    `Device: ${report.userAgent}`,
    ...(report.latencyMs !== undefined ? [`Latency: ${report.latencyMs} ms`] : []),
    '',
  ]
  for (const r of report.results) {
    lines.push(`[${LABEL[r.status]}] ${r.title}: ${r.summary}`)
    if (r.fix && (r.status === 'fail' || r.status === 'warn'))
      r.fix.steps.forEach((s, i) => lines.push(`    ${i + 1}. ${s}`))
  }
  return lines.join('\n')
}

/** Problems worth interrupting the user for (warnings about speed are not). */
export const blockingProblems = (results: readonly CheckResult[]): CheckResult[] =>
  results.filter(
    (r) =>
      r.status === 'fail' ||
      (r.status === 'warn' && (r.id === 'certificate' || r.id === 'address')),
  )
