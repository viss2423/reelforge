/** Builds the Fastify app over real services (temp data dir) for `inject`-driven route tests. */
import type { ReelStatus } from '@reelforge/core'
import type { FastifyInstance } from 'fastify'
import type { DataPaths, JobDefinition } from '../../src/contracts.ts'
import { AuthService } from '../../src/auth/index.ts'
import { SqliteStore } from '../../src/db/store.ts'
import { buildApp } from '../../src/http/app.ts'
import { EventBus } from '../../src/jobs/events.ts'
import { JobQueue } from '../../src/jobs/queue.ts'
import { Uploads } from '../../src/media/uploads.ts'
import { PacksService } from '../../src/packs/service.ts'
import { ReelMaker, reelJob, type MakerDeps } from '../../src/reels/maker.ts'
import { fakeToolchain, log, tempData } from '../helpers.ts'
import type { PlatformToolchain } from '../../src/toolchain.ts'

export interface Harness {
  app: FastifyInstance
  store: SqliteStore
  queue: JobQueue
  bus: EventBus
  auth: AuthService
  packs: PacksService
  uploads: Uploads
  reels: ReelMaker | undefined
  paths: DataPaths
  token: string
  deviceId: string
  /** Authorization header of the pre-paired test device. */
  headers: { authorization: string }
  cleanup(): Promise<void>
}

export interface HarnessOptions {
  maxUploadBytes?: number
  definitions?: JobDefinition[]
  tools?: Partial<PlatformToolchain>
  webDist?: string
  bundledPacks?: string
  packsUrl?: string
  chunkSize?: number
  heartbeatMs?: number
  /** Makes reels by itself. */
  reels?: Partial<MakerDeps>
  /** Told of finished reels from the start. */
  listen?: (s: ReelStatus) => void
  /** Data of an earlier server, kept by the caller (restarts). */
  data?: DataPaths
  /** Extra AppDeps (build, updates, requestRestart). */
  deps?: Partial<Parameters<typeof buildApp>[0]>
}

export const UPLOAD_CHUNK = 1024

export const makeApp = async (opts: HarnessOptions = {}): Promise<Harness> => {
  const { paths, cleanup } = opts.data
    ? { paths: opts.data, cleanup: () => Promise.resolve() }
    : await tempData()
  const store = new SqliteStore(paths.db)
  const bus = new EventBus()
  const packs = new PacksService({
    root: paths.packs,
    bundledDir: opts.bundledPacks,
    url: opts.packsUrl ?? 'http://127.0.0.1:9/packs',
    appVersion: '0.1.0',
    log,
    bus,
    requestTimeoutMs: 2_000,
  })
  await packs.init()
  const tools = fakeToolchain(opts.tools)
  const reels = opts.reels
    ? new ReelMaker({
        store,
        queue: () => queue,
        bus,
        paths,
        tools,
        packs,
        log,
        llm: () => false,
        ...opts.reels,
      })
    : undefined
  const queue: JobQueue = new JobQueue({
    store,
    bus,
    paths: () => paths,
    tools,
    log,
    definitions: [...(opts.definitions ?? []), ...(reels ? [reelJob(() => reels)] : [])],
  })
  queue.recover()
  if (opts.listen) reels?.onDone(opts.listen)
  reels?.start()
  queue.start()
  const uploads = new Uploads({
    store,
    paths,
    maxUploadBytes: opts.maxUploadBytes ?? 1024 * 1024,
    chunkSize: opts.chunkSize ?? UPLOAD_CHUNK,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
  })
  const auth = new AuthService(store)
  const app = await buildApp({
    version: '0.1.0',
    webDist: opts.webDist,
    paths,
    tools,
    store,
    queue,
    bus,
    uploads,
    auth,
    packs,
    log,
    urls: () => ['https://192.168.1.10:8443', 'https://localhost:8443'],
    tailscale: async () => ({ installed: false, running: false, ips: [] }),
    ...(reels ? { reels } : {}),
    ...(opts.heartbeatMs ? { heartbeatMs: opts.heartbeatMs } : {}),
    ...opts.deps,
  })
  await app.ready()
  reels?.attach(app)
  const { token, deviceId } = auth.issue('Test phone')
  return {
    app,
    store,
    queue,
    bus,
    auth,
    packs,
    uploads,
    reels,
    paths,
    token,
    deviceId,
    headers: { authorization: `Bearer ${token}` },
    cleanup: async () => {
      reels?.stop()
      await app.close()
      await queue.stop(1_000)
      store.close()
      await cleanup()
    },
  }
}

/** Remote (LAN phone) client address for inject: not loopback. */
export const REMOTE = '192.168.1.50'
