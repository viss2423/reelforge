import { describe, expect, it } from 'vitest'
import { chunkSizeFor, recordUplink, uplinkEstimate } from '@/lib/uplink.ts'

const MiB = 1024 * 1024
/** Megabits per second → bytes per second. */
const mbit = (n: number) => (n * 1e6) / 8

describe('uplink estimate', () => {
  it('learns a smoothed throughput and ignores tiny samples', () => {
    expect(uplinkEstimate()).toBeUndefined()
    recordUplink(1000, 10)
    expect(uplinkEstimate()).toBeUndefined()
    recordUplink(4 * MiB, 2_000) // 2 MiB/s
    expect(uplinkEstimate()).toBe(2 * MiB)
    recordUplink(4 * MiB, 4_000) // 1 MiB/s
    expect(uplinkEstimate()).toBe(1.5 * MiB)
  })

  it('sizes chunks so each takes ~8 s while three share the link', () => {
    expect(chunkSizeFor(undefined, 3)).toBeUndefined()
    // Relayed Tailscale (~2 Mb/s): 1 MiB chunks instead of 8.
    expect(chunkSizeFor(mbit(2), 3)).toBe(MiB)
    expect(chunkSizeFor(mbit(8), 3)).toBe(2 * MiB)
    expect(chunkSizeFor(mbit(20), 3)).toBe(4 * MiB)
    // Home Wi-Fi and faster: the host's 8 MiB.
    expect(chunkSizeFor(mbit(100), 3)).toBe(8 * MiB)
    expect(chunkSizeFor(mbit(1000), 3)).toBe(8 * MiB)
  })

  it('loses far less work per dropped connection on a slow link', () => {
    // Expected bytes lost per drop: half of each of the 3 chunks in flight.
    const lost = (chunk: number) => 3 * (chunk / 2)
    const relayed = chunkSizeFor(mbit(2), 3)!
    expect(lost(8 * MiB) / lost(relayed)).toBe(8)
  })
})
