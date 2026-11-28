import { describe, expect, it } from 'vitest'
import { deviceLabels } from '@/lib/devices.ts'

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
