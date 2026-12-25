/**
 * A slow link in front of a test server: a TCP proxy that delays each direction and caps the
 * bandwidth (all connections share it, as on a phone). It works below TLS, so it slows WebKit,
 * service workers and WebSockets too, which the browser's own network emulation does not.
 *
 *   const link = await slowLink({ target: 9543, oneWayMs: 60, bitsPerSecond: 5e6 })
 *   … browse https://localhost:<link.port> …
 *   link.stats()   // connections and bytes since the last reset()
 */
import net from 'node:net'

const CHUNK = 16 * 1024

/** One direction of the shared link: bytes leave one after another at the capped rate. */
class Lane {
  #freeAt = 0
  #bytesPerMs
  #delay
  bytes = 0
  constructor(bitsPerSecond, delay) {
    this.#bytesPerMs = bitsPerSecond / 8000
    this.#delay = delay
  }
  /** Milliseconds from now until `n` bytes have arrived at the far end. */
  book(n) {
    this.bytes += n
    const now = performance.now()
    this.#freeAt = Math.max(now, this.#freeAt) + n / this.#bytesPerMs
    return this.#freeAt - now + this.#delay
  }
}

const pipe = (from, to, lane, extraMs) => {
  // Not before the simulated TCP handshake is over.
  const opened = performance.now() + extraMs
  // In order, whatever the timers' rounding does.
  const queue = []
  let queued = 0
  let timer
  const pump = () => {
    timer = undefined
    while (queue.length && queue[0].due <= performance.now() + 0.5) {
      const { part } = queue.shift()
      if (!part) return to.destroyed || to.end()
      queued -= part.length
      if (!to.destroyed) to.write(part)
    }
    if (queued < 256 * 1024) from.resume()
    if (queue.length) timer = setTimeout(pump, Math.max(1, queue[0].due - performance.now()))
  }
  const push = (part) => {
    const due = Math.max(opened, performance.now()) + lane.book(part?.length ?? 0)
    queue.push({ part, due: Math.max(due, queue.at(-1)?.due ?? 0) })
    timer ??= setTimeout(pump, due - performance.now())
  }
  from.on('data', (data) => {
    for (let i = 0; i < data.length; i += CHUNK) push(data.subarray(i, i + CHUNK))
    queued += data.length
    // Backpressure: what the sender may have on its way (about a receive window).
    if (queued > 512 * 1024) from.pause()
  })
  from.on('end', () => push(undefined))
  from.on('error', () => push(undefined))
}

export const slowLink = async ({ target, oneWayMs = 60, bitsPerSecond = 5e6, port = 0 }) => {
  const down = new Lane(bitsPerSecond, oneWayMs)
  const up = new Lane(bitsPerSecond, oneWayMs)
  const sockets = new Set()
  let connections = 0
  let dead = false
  const server = net.createServer((client) => {
    connections++
    client.setNoDelay(true)
    const host = net.connect({ port: target, host: '127.0.0.1', noDelay: true })
    sockets.add(client).add(host)
    client.on('close', () => sockets.delete(client))
    host.on('close', () => sockets.delete(host))
    if (dead) return // accepted, never answered: a network that went away
    // The client's TCP handshake with this proxy was instant; a real one costs a round trip.
    pipe(client, host, up, 2 * oneWayMs)
    pipe(host, client, down, 0)
  })
  await new Promise((resolve) => server.listen(port, '::', resolve))
  return {
    port: server.address().port,
    stats: () => ({ connections, down: down.bytes, up: up.bytes }),
    reset: () => {
      connections = 0
      down.bytes = up.bytes = 0
    },
    /** Existing connections stop carrying data without closing, as after a network change. */
    freeze: () => {
      for (const s of sockets) {
        s.removeAllListeners('data')
        s.pause()
      }
    },
    /** Closes what is open, as a phone does with the sockets of an app put away. */
    drop: () => {
      for (const s of sockets) s.destroy()
    },
    set dead(v) {
      dead = v
    },
    close: () => {
      for (const s of sockets) s.destroy()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}
