/**
 * `/api/events` WebSocket: streams every ServerEvent to connected devices.
 *
 * - Each event is serialised ONCE and the same string is sent to every client.
 * - Backpressure: when a client's socket buffer is backed up (slow phone on bad Wi-Fi),
 *   superseded progress updates of running jobs are dropped for that client; state changes
 *   (job finished, asset ready, project saved) are always delivered. A client that falls
 *   hopelessly behind is disconnected and resyncs on reconnect.
 * - One heartbeat timer pings all clients; a client that missed a pong is terminated, so
 *   dead phones (Wi-Fi switched off) don't hold buffers forever.
 * - Revoking a device closes its sockets immediately.
 * - Before a notification the device is asked whether it shows the reel already.
 */
import type { ServerEvent } from '@reelforge/core'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import type { AppDeps } from '../deps.ts'

/** Above this many buffered bytes, droppable events are skipped for the client. */
const SOFT_LIMIT = 256 * 1024
/** Above this the client is disconnected (it will reconnect and refetch state). */
const HARD_LIMIT = 8 * 1024 * 1024
/** Close code for revoked devices (4000-4999 are application-defined). */
export const WS_CLOSE_REVOKED = 4401
/** The standard's "service restart": the next version is about to answer. */
export const WS_CLOSE_UPDATE = 1012

/**
 * What a phone hears when the server ends: 1001 "going away", or that the next version takes over.
 * The app then waits for that instead of reporting a lost computer.
 */
export const goodbye = (deps: Pick<AppDeps, 'restart'>): [code: number, reason: string] => {
  const state = deps.restart?.state
  return state && state !== 'failed'
    ? [WS_CLOSE_UPDATE, 'updating']
    : [1001, 'server shutting down']
}

const PING = Buffer.from('{"type":"ping"}')
const PONG = '{"type":"pong"}'
/** Longest message a client has a reason to send. */
const SAID_MAX = 512
/** A page that is awake answers well within this. */
const ANSWER_MS = 3_000

interface Client {
  socket: WebSocket
  deviceId: string
  alive: boolean
}

const droppable = (event: ServerEvent): boolean =>
  event.type === 'job' && event.job.status === 'running'

export const eventRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const clients = new Set<Client>()

  const send = (client: Client, data: string, canDrop: boolean): void => {
    const { socket } = client
    if (socket.readyState !== socket.OPEN) return
    const buffered = socket.bufferedAmount
    if (buffered > HARD_LIMIT) {
      socket.terminate()
      return
    }
    if (canDrop && buffered > SOFT_LIMIT) return
    socket.send(data)
  }

  const unsubscribe = deps.bus.subscribe((event) => {
    if (clients.size === 0) return
    // Nobody asked for it, and it may never be needed.
    if (event.type === 'job' && event.job.kind === 'export.ahead') return
    const data = JSON.stringify(event)
    const canDrop = droppable(event)
    for (const client of clients) send(client, data, canDrop)
  })

  const offRevoke = deps.auth.onRevoke((deviceId) => {
    for (const client of clients)
      if (client.deviceId === deviceId) client.socket.close(WS_CLOSE_REVOKED, 'device revoked')
  })

  const asked = new Set<(deviceId: string, projectId: string) => void>()
  if (deps.push)
    deps.push.watching = (deviceId, projectId) => {
      const mine = [...clients].filter((c) => c.deviceId === deviceId)
      if (!mine.length) return Promise.resolve(false)
      return new Promise((resolve) => {
        const end = (seen: boolean) => {
          clearTimeout(timer)
          asked.delete(answered)
          resolve(seen)
        }
        const answered = (d: string, p: string) => {
          if (d === deviceId && p === projectId) end(true)
        }
        const timer = setTimeout(() => end(false), ANSWER_MS)
        asked.add(answered)
        const data = JSON.stringify({ type: 'ask', projectId } satisfies ServerEvent)
        for (const c of mine) send(c, data, false)
      })
    }
  const heard = (deviceId: string, data: Buffer): void => {
    if (!asked.size || data.length > SAID_MAX) return
    let said: unknown
    try {
      said = JSON.parse(data.toString())
    } catch {
      return
    }
    const { type, projectId } = (said ?? {}) as { type?: unknown; projectId?: unknown }
    if (type === 'showing' && typeof projectId === 'string')
      for (const answered of asked) answered(deviceId, projectId)
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate()
        continue
      }
      client.alive = false
      client.socket.ping()
    }
  }, deps.heartbeatMs ?? 30_000)
  heartbeat.unref()

  app.addHook('onClose', async () => {
    clearInterval(heartbeat)
    unsubscribe()
    offRevoke()
    const bye = goodbye(deps)
    for (const client of clients) client.socket.close(...bye)
    clients.clear()
  })

  app.get('/api/events', { websocket: true }, (socket, req) => {
    // The auth hook already rejected unauthenticated upgrades.
    const device = req.device
    const deviceId = device?.id ?? ''
    const client: Client = { socket, deviceId, alive: true }
    clients.add(client)
    // Presence: an open socket means the device is here; its heartbeats keep "last seen"
    // current while the app sits idle (no other requests).
    const closed = device ? deps.auth.socketOpened(device) : () => undefined
    const gone = () => {
      clients.delete(client)
      closed()
    }
    socket.on('pong', () => {
      client.alive = true
    })
    socket.on('close', gone)
    socket.on('error', gone)
    // Clients only listen, apart from their answer to `ask` and an application-level
    // heartbeat (`{"type":"ping"}`):
    // browsers cannot send protocol pings, so they detect dead sockets this way.
    socket.on('message', (data, isBinary) => {
      client.alive = true
      if (isBinary || !Buffer.isBuffer(data)) return
      if (data.equals(PING)) {
        socket.send(PONG)
        if (device) deps.auth.seen(device)
      } else heard(deviceId, data)
    })
    // build/webBuild let the PWA notice a deploy and offer "Update available".
    const web = deps.webBuild?.()
    socket.send(
      JSON.stringify({
        type: 'hello',
        serverVersion: deps.version,
        deviceId,
        ...(deps.build ? { build: deps.build.sha } : {}),
        ...(web ? { webBuild: web.sha } : {}),
      }),
    )
  })
}
