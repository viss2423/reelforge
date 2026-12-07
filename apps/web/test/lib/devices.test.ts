import { describe, expect, it } from 'vitest'
import {
  connectionLabel,
  deviceLabels,
  NOT_BACK_AFTER_MS,
  notBackSincePairing,
} from '@/lib/devices.ts'

describe('device presence helpers', () => {
  it('describes how a device connects, claiming no Tailscale path it was not told', () => {
    expect(connectionLabel(undefined)).toBeUndefined()
    expect(connectionLabel({ kind: 'lan', address: '192.168.1.4' })).toBe('Home network')
    expect(connectionLabel({ kind: 'tailscale', address: '100.88.0.1' })).toBe('Tailscale')
    expect(
      connectionLabel({ kind: 'tailscale', address: '100.88.0.1', tailscale: { state: 'idle' } }),
    ).toBe('Tailscale')
    expect(
      connectionLabel({
        kind: 'tailscale',
        address: '100.88.0.1',
        tailscale: { state: 'relayed', via: 'fra' },
      }),
    ).toBe('Tailscale, relayed (fra)')
    expect(
      connectionLabel({
        kind: 'tailscale',
        address: '100.88.0.1',
        proxied: true,
        tailscale: { state: 'direct' },
      }),
    ).toBe('Tailscale, direct via tailscale serve')
    expect(connectionLabel({ kind: 'this-computer', address: '::1' })).toBe('This computer')
  })

  it('spots devices that paired and never came back', () => {
    const created = '2026-12-07T10:00:00.000Z'
    const t0 = Date.parse(created)
    const later = t0 + NOT_BACK_AFTER_MS + 1
    // The incident: last seen stuck at pairing time.
    expect(notBackSincePairing({ createdAt: created, lastSeenAt: created }, later)).toBe(true)
    expect(
      notBackSincePairing(
        { createdAt: created, lastSeenAt: new Date(t0 + 1_000).toISOString() },
        later,
      ),
    ).toBe(true)
    // Too early to tell, used after pairing, or connected right now.
    expect(notBackSincePairing({ createdAt: created, lastSeenAt: created }, t0 + 60_000)).toBe(
      false,
    )
    expect(
      notBackSincePairing(
        { createdAt: created, lastSeenAt: new Date(t0 + 5 * 60_000).toISOString() },
        later,
      ),
    ).toBe(false)
    expect(
      notBackSincePairing({ createdAt: created, lastSeenAt: created, online: true }, later),
    ).toBe(false)
    expect(notBackSincePairing({}, later)).toBe(false)
  })
})

const WIN_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 15; CPH2611) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

describe('deviceLabels', () => {
  it('names generic devices after their platform and browser', () => {
    const l = deviceLabels([
      { id: 'a', name: 'This computer', userAgent: WIN_CHROME },
      { id: 'b', name: 'Android · Chrome', userAgent: ANDROID_CHROME },
    ])
    expect(l.get('a')).toBe('Windows · Chrome')
    expect(l.get('b')).toBe('Android · Chrome')
  })

  it('never shows two rows with the same name', () => {
    const l = deviceLabels([
      { id: 'a', name: 'This computer', userAgent: WIN_CHROME, createdAt: '2026-11-02T10:00:00Z' },
      { id: 'b', name: 'This computer', userAgent: WIN_CHROME, createdAt: '2026-11-20T10:00:00Z' },
      { id: 'c', name: 'This computer' },
      { id: 'd', name: 'This computer' },
    ])
    const names = [...l.values()]
    expect(new Set(names).size).toBe(4)
    expect(l.get('a')).toMatch(/^Windows · Chrome · paired /)
    expect(l.get('c')).toBe('This computer (1)')
    expect(l.get('d')).toBe('This computer (2)')
  })

  it('numbers devices that also paired on the same day', () => {
    const at = '2026-11-02T10:00:00Z'
    const l = deviceLabels([
      { id: 'a', name: 'Phone', createdAt: at },
      { id: 'b', name: 'Phone', createdAt: at },
    ])
    expect(l.get('a')).not.toBe(l.get('b'))
  })
})
