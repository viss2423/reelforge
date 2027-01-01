/**
 * Server composition root: config → store → toolchain → queue (+ recovery) → packs →
 * certificates → HTTPS app + HTTP landing server. `startServer` returns a handle whose
 * `close()` shuts everything down in order; `index.ts` adds signals and the banner.
 */
import { existsSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Server as HttpsServer } from 'node:https'
import type { FastifyInstance } from 'fastify'
import { warmCutOuts } from './ai/index.ts'
import { sharedBatchLlm, sharedLlm, shutdownLlms } from './ai/llm/index.ts'
import { AuthService } from './auth/index.ts'
import { detectServerBuild, webBuildReader, type BuildInfo } from './build.ts'
import { type Config, dataPaths, ensureDataPaths, REPO_ROOT } from './config.ts'
import type { DataPaths } from './contracts.ts'
import { copyBeforeMigrating, readSetting, SqliteStore } from './db/store.ts'
import { buildApp } from './http/app.ts'
import { busyOf } from './http/routes/admin.ts'
import { EventBus } from './jobs/events.ts'
import { runMaintenance } from './jobs/maintenance.ts'
import { JobQueue } from './jobs/queue.ts'
import { allJobDefinitions } from './jobs/registry.ts'
import { isPushService, PushService } from './push/service.ts'
import { HOST_ORIGIN, ReelMaker, reelJob } from './reels/maker.ts'
import { AHEAD, aheadJob, SaveAhead } from './render/ahead.ts'
import { keyOf } from './render/current.ts'
import { waitForLock } from './lock.ts'
import type { AppLogger } from './logger.ts'
import { backfillFilms } from './ai/film/index.ts'
import { pictureModel } from './ai/pictureRead.ts'
import { backfillSongs, backfillSubjects } from './media/jobs.ts'
import { backfillPictures } from './media/fingerprint.ts'
import { backfillTaken } from './media/taken.ts'
import { uprightPhotos } from './media/upright.ts'
import { Uploads } from './media/uploads.ts'
import { CertManager, hostSans, type TlsMaterial } from './net/certs.ts'
import { hostAddresses, hostName, httpsUrls, primaryLanAddress } from './net/interfaces.ts'
import { sceneModel } from './ai/sceneHint.ts'
import { objectModel } from './ai/labels.ts'
import { configureMusic, musicServiceFor } from './music/index.ts'
import { onMains } from './power.ts'
import type { Restart } from './restart.ts'
import { buildLandingApp } from './net/landing.ts'
import { MDNS_NAME, startMdns } from './net/mdns.ts'
import { detectTailscale, publicUrl } from './net/tailscale.ts'
import { sheets } from './media/paper/index.ts'
import { ensureSoundKit } from './media/soundkit.ts'
import { PacksService } from './packs/service.ts'
import { detectToolchain, type EncoderCache, type PlatformToolchain } from './toolchain.ts'
import type { LlmPort } from './trends/llm-port.ts'
import { TrendsService, trendsJob, type TrendsSettings } from './trends/service.ts'
import { UpdateService, type UpdateSettings } from './update/service.ts'

/**
 * Listens and returns the bound port. The default host '::' is dual stack: `localhost`
 * and `.local` names can resolve to IPv6 first, and some clients (WebKit) don't fall back
 * to IPv4. A host without IPv6 binds 0.0.0.0 instead.
 */
const listen = async (app: FastifyInstance, port: number, host: string): Promise<number> => {
  try {
    await app.listen({ port, host })
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (host !== '::' || (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL')) throw err
    await app.listen({ port, host: '0.0.0.0' })
  }
  return (app.server.address() as AddressInfo).port
}

/** A server that is just ending closes the library within 10 s. */
const LIBRARY_WAIT_MS = 20_000
const ENCODER_CACHE_KEY = 'toolchain.encoders'
/** The song library is filled once the app has settled, some songs at a time until it is full. */
const STOCK_DELAY_MS = 60_000
const STOCK_EVERY_MS = 20 * 60_000
/** An upload without a chunk for this long is not going on (a chunk takes long on a phone). */
const UPLOAD_QUIET_MS = 60_000
const MAINTENANCE_INTERVAL_MS = 3_600_000
const INTERFACE_POLL_MS = 30_000

export interface ServerHandle {
  config: Config
  /** Commit this server runs. */
  build: BuildInfo
  paths: DataPaths
  tools: PlatformToolchain
  store: SqliteStore
  queue: JobQueue
  packs: PacksService
  trends: TrendsService
  auth: AuthService
  app: FastifyInstance
  landing: FastifyInstance
  /** Actual bound ports (differ from config when 0 was requested). */
  httpsPort: number
  httpPort: number
  /** CA certificate (PEM) clients must trust. */
  caPem: string
  /** Reachable HTTPS base URLs (LAN first). */
  urls: () => string[]
  /** Whether a restart now would interrupt somebody's work. */
  busy(): boolean
  close(): Promise<void>
}

export interface StartOptions {
  log: AppLogger
  /** Skip the startup pack sync (tests, offline). */
  syncPacks?: boolean
  /** Local LLM for the trend engine (default: the shared llama.cpp instance; ranking/remix only when no model is installed). */
  llm?: LlmPort
  /** Don't schedule trend refreshes (tests). Manual refreshes still work. */
  scheduleTrends?: boolean
  /** What a loopback `POST /api/admin/restart` asks for the next version (main.ts). */
  restart?: Pick<Restart, 'request' | 'state'>
  /** How long to wait for another server to let go of the library. */
  libraryWaitMs?: number
  /** From `prepareServer`; without it the start finds these things itself. */
  prepared?: Prepared
}

const TRENDS_SETTINGS_KEY = 'trends.settings'

/** What a start needs to know about the computer. */
export interface Prepared {
  tools: PlatformToolchain
  certs: CertManager
  tls: TlsMaterial
  build: BuildInfo
  /** Newly verified: to be remembered in the settings. */
  encoders: EncoderCache | undefined
}

/**
 * The part of a start that leaves the library alone (it only reads one setting): while an earlier
 * version still answers, the next one can have this behind it. It is most of the time.
 */
export const prepareServer = async (config: Config, log: AppLogger): Promise<Prepared> => {
  const paths = dataPaths(config.dataDir)
  await ensureDataPaths(paths)
  const t0 = performance.now()
  let encoders: EncoderCache | undefined
  const hostname = hostName()
  const certs = new CertManager({
    dir: paths.certs,
    hostname,
    log,
    sans: async () => {
      const ts = await detectTailscale()
      return hostSans({
        hostname,
        ips: [...hostAddresses().map((a) => a.address), ...ts.ips],
        extraDns: ts.dnsName ? [ts.dnsName] : [],
      })
    },
  })
  const [tools, tls] = await Promise.all([
    detectToolchain({
      paths,
      log,
      ffmpegPath: config.ffmpegPath,
      skipEncoderProbe: config.skipEncoderProbe,
      cache: {
        get: () => readSetting<EncoderCache>(paths.db, ENCODER_CACHE_KEY),
        set: (v) => (encoders = v),
      },
    }),
    certs.init(),
  ])
  log.info(
    {
      ffmpeg: tools.ffmpegVersion,
      hwEncoders: tools.hwEncoders,
      ms: Math.round(performance.now() - t0),
    },
    'toolchain ready',
  )
  return { tools, certs, tls, build: detectServerBuild(REPO_ROOT), encoders }
}

/** Boots the whole server. Throws (after cleaning up) when a step fails. */
export const startServer = async (config: Config, opts: StartOptions): Promise<ServerHandle> => {
  const { log } = opts
  const paths = dataPaths(config.dataDir)
  await ensureDataPaths(paths)
  const cleanup: Array<() => Promise<void> | void> = []
  const fail = async (err: unknown): Promise<never> => {
    for (const fn of cleanup.toReversed()) await Promise.resolve(fn()).catch(() => undefined)
    throw err
  }

  try {
    // One server at a time: a second one would take the jobs of the first for interrupted ones.
    const release = await waitForLock(
      path.join(paths.root, 'library.lock'),
      opts.libraryWaitMs ?? LIBRARY_WAIT_MS,
      () => log.info('another ReelForge has this library open; waiting for it to end'),
    )
    if (!release) throw new Error('another ReelForge is running with this library')
    cleanup.push(release)
    const copy = path.join(paths.root, 'backups', 'before-migration.sqlite')
    if (copyBeforeMigrating(paths.db, copy)) log.info('library copied before its migration')
    const store = new SqliteStore(paths.db)
    cleanup.push(() => store.close())

    const { tools, certs, tls, build, encoders } =
      opts.prepared ?? (await prepareServer(config, log))
    if (encoders) store.setSetting(ENCODER_CACHE_KEY, encoders)

    const bus = new EventBus((err) => log.error({ err }, 'event listener failed'))
    const packs = new PacksService({
      root: paths.packs,
      bundledDir: config.repoPacksDir,
      url: config.packsUrl,
      appVersion: config.version,
      log,
      bus,
    })
    await packs.init()
    cleanup.push(() => {
      packs.stop()
      return packs.idle()
    })

    const trends = new TrendsService({
      dataRoot: paths.root,
      packs,
      config: config.trends,
      llm: opts.llm ?? sharedLlm(paths, log),
      // The daily run's calls decode together on the multi-slot instance (README: trends).
      ...(opts.llm ? {} : { batchLlm: sharedBatchLlm(paths, log) }),
      mains: () => onMains(),
      log,
      ffmpeg: tools.ffmpeg,
      userAgent: `ReelForge/${config.version} (self-hosted trend engine; +https://github.com/viss2423/reelforge)`,
      settings: {
        get: () => store.getSetting<TrendsSettings>(TRENDS_SETTINGS_KEY),
        set: (v) => store.setSetting(TRENDS_SETTINGS_KEY, v),
      },
    })
    await trends.init()
    configureMusic({
      online: config.musicOnline,
      jamendoClientId: config.jamendoClientId,
      ...(config.musicCacheBytes ? { maxCacheBytes: config.musicCacheBytes } : {}),
      log,
      trendSounds: () => trends.soundProfiles(),
      usedTracks: () => {
        const used = new Map<string, number>()
        for (const a of store.listAssets())
          if (a.music) used.set(a.music.trackId, (used.get(a.music.trackId) ?? 0) + 1)
        return used
      },
      // Photos on their way need the line as much as a reel needs the processor.
      busy: () => queue.busyJobs().length > 0 || uploads.activeCount(UPLOAD_QUIET_MS) > 0,
      mains: () => onMains(),
    })
    cleanup.push(() => trends.close())

    const queue = new JobQueue({
      store,
      bus,
      // Jobs see the currently active pack tree (it changes when a sync lands).
      paths: () => ({ ...paths, packs: packs.dir ?? paths.packs }),
      tools,
      log,
      definitions: [
        ...allJobDefinitions(),
        trendsJob(() => trends),
        reelJob(() => reels),
        aheadJob((project, settings) => keyOf({ store, build: build.sha }, project, settings)),
      ],
      concurrency: { 'gpu-encode': config.gpuEncodeConcurrency },
      build: build.sha,
    })
    const warming = new AbortController()
    cleanup.push(() => warming.abort())
    const reels = new ReelMaker({
      store,
      queue: () => queue,
      bus,
      paths,
      tools,
      packs,
      log,
      warm: () => warmCutOuts(paths, warming.signal),
    })
    const ahead = new SaveAhead({
      store,
      queue: () => queue,
      paths,
      log,
      build: build.sha,
      working: (id) => reels.status(id)?.state === 'working',
      mains: () => onMains(),
    })
    cleanup.push(() => ahead.stop())
    const recovered = queue.recover()
    if (recovered.queued + recovered.requeued + recovered.failed > 0)
      log.info(recovered, 'recovered jobs from previous run')
    const { testPushOrigin } = config
    // Reels are made without them too.
    const push = await PushService.open({
      dir: path.join(paths.root, 'push'),
      store,
      reelStatus: (id) => reels.status(id),
      log,
      ...(testPushOrigin
        ? { allowed: (e) => e.startsWith(`${testPushOrigin}/`) || isPushService(e) }
        : {}),
    }).catch((err: unknown) => {
      log.warn({ err }, 'notifications unavailable')
      return undefined
    })
    if (push) {
      cleanup.push(() => push.stop())
      bus.subscribe((e) => push.onEvent(e))
      reels.onDone((s) => {
        if (s.state !== 'working' && s.state !== 'cancelled')
          void push.notify(`reel-${s.state}`, s.projectId)
      })
    }
    // Before anything is edited: reels are laid out by the size of their photos.
    const turned = await uprightPhotos({
      store,
      paths,
      ffprobe: tools.ffprobe,
      remake: (id, anew) => {
        queue.enqueue('thumbnails', { assetId: id, pictureOnly: !anew }, { assetId: id })
        if (anew && store.getAsset(id)?.matte)
          queue.enqueue('matte', { assetId: id, model: 'auto', force: true }, { assetId: id })
      },
      onProject: (projectId, revision) =>
        bus.emit({ type: 'project', projectId, revision, origin: HOST_ORIGIN }),
      onReel: (id, from, to, fix) => reels.corrected(id, from, to, fix),
      warn: (err, assetId) => log.warn({ err, assetId }, 'size of a photo not read again'),
    })
    if (turned) log.info({ photos: turned }, 'photos kept on their side have their true shape now')
    reels.start()
    void push?.resume()
    queue.start()
    bus.subscribe((e) => ahead.onEvent(e))
    // Made by the version before this one: once more, when the start is over.
    for (const { job } of store.jobsOfKind(AHEAD))
      if (job.projectId) ahead.touch(job.projectId, 60_000)
    // Reels do without the effects when they cannot be stored.
    await ensureSoundKit(paths, store, (kind, payload, o) => queue.enqueue(kind, payload, o)).catch(
      (err: unknown) => log.warn({ err }, 'sound effects unavailable'),
    )
    // So that the first handmade reel does not wait for them. Only where pictures are read:
    // without that there is no such reel.
    if (pictureModel(paths))
      void sheets({
        paths,
        store,
        ffmpeg: tools.ffmpeg,
        onMade: (asset) => bus.emit({ type: 'asset', asset }),
      }).catch((err: unknown) => log.warn({ err }, 'sheets of paper unavailable'))
    const backfill = backfillSubjects(
      store.listAssets(),
      (kind, payload, o) => queue.enqueue(kind, payload, o),
      objectModel(paths) !== undefined,
      sceneModel(paths) !== undefined,
      pictureModel(paths) !== undefined,
    )
    const films = backfillFilms(store.listAssets(), (kind, payload, o) =>
      queue.enqueue(kind, payload, o),
    )
    const songs = backfillSongs(store.listAssets(), (kind, payload, o) =>
      queue.enqueue(kind, payload, o),
    )
    if (songs) log.info({ songs }, 'making light versions of earlier songs')
    void backfillTaken(store.listAssets(), paths, (id, taken) => {
      if (store.getAsset(id)) store.patchAsset(id, { taken })
    }).catch((err: unknown) => log.warn({ err }, 'dates of earlier photos not read'))
    void backfillPictures(store.listAssets(), paths, (id, picture) => {
      if (store.getAsset(id)) bus.emit({ type: 'asset', asset: store.patchAsset(id, { picture }) })
    }).catch((err: unknown) => log.warn({ err }, 'earlier photos not recognised'))
    if (films) log.info({ films }, 'looking through earlier videos for Auto edit')
    if (backfill) log.info({ assets: backfill }, 'analysing earlier media for Auto edit')
    // Reverse order: the queue stops (aborting LLM jobs) before the model process is killed.
    cleanup.push(() => shutdownLlms())
    cleanup.push(() => queue.stop())
    trends.start(queue, { schedule: opts.scheduleTrends !== false })

    const maintain = (): void => {
      runMaintenance({
        store,
        paths,
        log,
        jobRetentionMs: config.jobRetentionMs,
        exportRetentionMs: config.exportRetentionMs,
        isActiveJob: (id) => queue.active(id) !== undefined,
      }).then(
        (report) => log.debug(report, 'maintenance done'),
        (err: unknown) => log.warn({ err }, 'maintenance failed'),
      )
    }
    const maintenanceTimer = setInterval(maintain, MAINTENANCE_INTERVAL_MS)
    maintenanceTimer.unref()
    cleanup.push(() => clearInterval(maintenanceTimer))
    maintain()

    // Songs of every mood on the host, so a request for music is not a web search.
    if (config.musicOnline && opts.scheduleTrends !== false && process.env.NODE_ENV !== 'test') {
      const stopped = new AbortController()
      const stock = (): void => {
        musicServiceFor(paths, tools)
          .stock(stopped.signal)
          .then(
            (added) => added && log.info({ added }, 'songs stocked'),
            (err: unknown) => stopped.signal.aborted || log.warn({ err }, 'stocking songs failed'),
          )
      }
      // The song lists of a new host, so its first reel need not wait for them.
      void musicServiceFor(paths, tools).warm(stopped.signal)
      const first = setTimeout(stock, STOCK_DELAY_MS)
      const again = setInterval(stock, STOCK_EVERY_MS)
      first.unref()
      again.unref()
      cleanup.push(() => {
        clearTimeout(first)
        clearInterval(again)
        stopped.abort()
      })
    }

    const uploads = new Uploads({ store, paths, maxUploadBytes: config.maxUploadBytes })
    const auth = new AuthService(store, { fixedCode: config.testPairCode })
    if (config.testPairCode) log.warn('test pairing code enabled (REELFORGE_TEST_PAIR_CODE)')

    const hostname = hostName()
    cleanup.push(() => certs.stop())

    let httpsPort = config.httpsPort
    const portSuffix = (): string => (httpsPort === 443 ? '' : `:${httpsPort}`)
    // The MagicDNS name (in the certificate already) is THE address to use from anywhere:
    // it comes first. Refreshed with the interface poll (the tailnet name can change).
    // With Tailscale Funnel on, its public address does, which needs no Tailscale on the phone.
    let ts = await detectTailscale()
    const tsPoll = setInterval(() => {
      void detectTailscale().then((now) => {
        ts = now
      })
    }, INTERFACE_POLL_MS)
    tsPoll.unref()
    cleanup.push(() => clearInterval(tsPoll))
    const urls = (): string[] => [
      ...[publicUrl(ts, httpsPort)].filter((u) => u !== undefined),
      ...(ts.dnsName ? [`https://${ts.dnsName}${portSuffix()}`] : []),
      ...httpsUrls(httpsPort),
      ...(config.mdns ? [`https://${MDNS_NAME}${portSuffix()}`] : []),
      `https://${hostname}.local${portSuffix()}`,
      `https://localhost${portSuffix()}`,
    ]
    log.info({ build }, 'build')
    let landingPort: number | undefined
    const writes = { open: 0 }
    const app = await buildApp({
      writes,
      version: config.version,
      build,
      webBuild: webBuildReader(config.webDist),
      updates: new UpdateService({
        dataDir: paths.root,
        root: REPO_ROOT,
        settings: {
          get: () => store.getSetting<UpdateSettings>('updates.settings'),
          set: (v) => store.setSetting('updates.settings', v),
        },
      }),
      ...(opts.restart ? { restart: opts.restart } : {}),
      webDist: config.webDist,
      paths,
      tools,
      store,
      queue,
      bus,
      uploads,
      auth,
      packs,
      trends,
      reels,
      ahead,
      ...(push ? { push } : {}),
      log,
      urls,
      tailscale: () => detectTailscale(),
      httpPort: () => landingPort,
      https: { key: tls.key, cert: tls.cert },
      http2: config.http2,
    })
    cleanup.push(() => app.close())
    cleanup.push(() => reels.stop())
    reels.attach(app)
    httpsPort = await listen(app, config.httpsPort, config.host)

    // New LAN address / Wi-Fi network → new leaf, swapped into live TLS without a restart.
    certs.watch(INTERFACE_POLL_MS, (next) => {
      ;(app.server as unknown as HttpsServer).setSecureContext({ key: next.key, cert: next.cert })
      log.info({ sans: next.sans }, 'TLS certificate hot-swapped')
    })

    const landing = buildLandingApp({
      httpsPort,
      caDer: () => certs.tls.caDer,
      fallbackHost: () => primaryLanAddress() ?? 'localhost',
      log,
    })
    cleanup.push(() => landing.close())
    const httpPort = await listen(landing, config.httpPort, config.host)
    landingPort = httpPort

    if (config.mdns) {
      const mdns = startMdns({ log })
      cleanup.push(() => mdns.stop())
    }

    if (opts.syncPacks !== false && config.packsSync) packs.start(config.packsSyncIntervalMs)

    // People work with this version from here on: the copy is no way back for the keeper any more,
    // only for the updater, should it find that this version is wrong after all.
    if (existsSync(copy))
      await rename(copy, path.join(paths.root, 'backups', 'last-migration.sqlite'))

    let closing: Promise<void> | undefined
    return {
      config,
      build,
      paths,
      tools,
      store,
      queue,
      packs,
      trends,
      auth,
      app,
      landing,
      httpsPort,
      httpPort,
      caPem: tls.ca,
      urls,
      busy: () => !busyOf({ queue, uploads, writes }).idle,
      close: () =>
        (closing ??= (async () => {
          // Stop accepting first, then let jobs persist their state, then close the DB.
          for (const fn of cleanup.toReversed()) {
            try {
              await fn()
            } catch (err) {
              log.warn({ err }, 'shutdown step failed')
            }
          }
        })()),
    }
  } catch (err) {
    return fail(err)
  }
}
