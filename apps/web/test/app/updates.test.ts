import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyServerEvent, createQueryClient } from '@/api/queries.ts'
import { buildLabel, isNewerBuild, onServedBuild, setUpdateChecker } from '@/app/updates.ts'

afterEach(() => setUpdateChecker(undefined))

describe('app updates', () => {
  it('compares build ids, ignoring dev builds', () => {
    expect(isNewerBuild('bbbbbbbbbbbb', 'aaaaaaaaaaaa')).toBe(true)
    expect(isNewerBuild('aaaaaaaaaaaa', 'aaaaaaaaaaaa')).toBe(false)
    expect(isNewerBuild(undefined, 'aaaaaaaaaaaa')).toBe(false)
    expect(isNewerBuild('dev', 'aaaaaaaaaaaa')).toBe(false)
    expect(isNewerBuild('bbbbbbbbbbbb', 'dev')).toBe(false)
  })

  it('a hello announcing another web build asks the service worker to update', () => {
    const check = vi.fn<() => Promise<void>>(async () => undefined)
    setUpdateChecker(check)
    onServedBuild('test00000000') // same as this test build
    expect(check).not.toHaveBeenCalled()
    applyServerEvent(createQueryClient(), {
      type: 'hello',
      serverVersion: '0.1.0',
      deviceId: 'd',
      webBuild: 'ffffffffffff',
    })
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('labels builds', () => {
    expect(buildLabel('dev', '')).toBe('dev build')
    expect(buildLabel('0123456789ab', '')).toBe('build 0123456')
    expect(buildLabel('0123456789ab', '2026-11-28T10:00:00Z')).toMatch(/^build 0123456 \(.*2026\)$/)
  })
})
