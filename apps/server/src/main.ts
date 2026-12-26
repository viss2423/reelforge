/**
 * The ReelForge server as a program (index.ts starts it): boots everything, prints the startup
 * banner with LAN URLs and a terminal QR code for pairing a phone, and shuts down gracefully on
 * SIGINT/SIGTERM.
 */
import QRCode from 'qrcode'
import { loadConfig } from './config.ts'
import { createLogger } from './logger.ts'
import { RESTART_EXIT_CODE } from './http/routes/admin.ts'
import { pairUrl } from './http/routes/auth.ts'
import { primaryLanAddress } from './net/interfaces.ts'
import { keptServer } from './kept.ts'
import { Restart } from './restart.ts'
import { prepareServer, startServer, type ServerHandle } from './server.ts'

const SHUTDOWN_TIMEOUT_MS = 10_000

const banner = async (server: ServerHandle): Promise<string> => {
  const { code } = server.auth.pairing.current()
  const lan = primaryLanAddress()
  const portSuffix = (port: number, def: number): string => (port === def ? '' : `:${port}`)
  const pairTarget = pairUrl(
    lan ? `https://${lan}${portSuffix(server.httpsPort, 443)}` : server.urls()[0]!,
    code,
  )
  const qr = await QRCode.toString(pairTarget, { type: 'terminal', small: true })
  const setup = lan ? `http://${lan}${portSuffix(server.httpPort, 80)}` : undefined
  const lines = [
    '',
    `  ReelForge ${server.config.version} is running`,
    '',
    ...server.urls().map((u) => `    ${u}`),
    '',
    `  Pair a phone: scan the QR code (code ${code}, valid 5 minutes).`,
    ...(setup ? [`  First time on a device? Open ${setup} to install the certificate.`] : []),
    `  Data: ${server.paths.root}`,
    '',
    qr,
  ]
  return lines.join('\n')
}

const main = async (): Promise<void> => {
  const config = loadConfig()
  const log = createLogger(config)
  const kept = keptServer()
  let server: ServerHandle | undefined
  let stopping = false
  const shutdown = (signal: string, exitCode = 0): void => {
    if (stopping) return
    stopping = true
    log.info({ signal }, 'shutting down')
    // Only ready so far: the library was never opened.
    if (!server) process.exit(exitCode)
    const force = setTimeout(() => {
      log.error('shutdown timed out; exiting')
      process.exit(exitCode || 1)
    }, SHUTDOWN_TIMEOUT_MS)
    force.unref()
    server.close().then(
      () => {
        kept?.say('left')
        kept?.release()
        log.flush()
        process.exitCode = exitCode
        // a restart must not wait for stray handles (sockets of unreachable phones)
        if (exitCode !== 0) setTimeout(() => process.exit(exitCode), 200).unref()
      },
      (err: unknown) => {
        log.error({ err }, 'shutdown failed')
        process.exitCode = 1
        kept?.release()
      },
    )
  }

  const restart = new Restart({
    kept,
    busy: () => server?.busy() ?? false,
    // A planned restart (self-update): exit with 75 so the launcher relaunches at once.
    leave: () => shutdown('restart', RESTART_EXIT_CODE),
    stayed: process.env.REELFORGE_STAYED === '1',
  })
  try {
    const go = new Promise<void>((resolve) => kept?.on('go', resolve))
    kept?.on('stop', () => shutdown('stop'))
    kept?.onAlone(() => shutdown('no keeper', 1))
    const prepared = await prepareServer(config, log)
    if (kept) {
      kept.say('ready')
      await go
    }
    server = await startServer(config, { log, prepared, restart })
    kept?.say('up')
  } catch (err) {
    log.error({ err }, 'ReelForge failed to start')
    process.exitCode = 1
    kept?.release()
    return
  }
  // The banner is for humans at a terminal; headless (autostart) runs only log the URLs.
  if (process.stdout.isTTY) process.stdout.write(`${await banner(server)}\n`)
  else log.info({ urls: server.urls() }, 'ReelForge is running')

  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
  // Windows console close / Ctrl+Break.
  process.once('SIGBREAK', () => shutdown('SIGBREAK'))
}

await main()
