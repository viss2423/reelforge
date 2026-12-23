import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyWhenIdle, canReloadNow, QUIET_MS } from '@/app/autoUpdate.ts'
import { holdUpdate, watchFilePickers } from '@/app/updates.ts'
import { isHomeOnly } from '@/screens/settings/HostAccess.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { uploadsStore, type UploadTask } from '@/state/uploads.ts'
import { makeProject } from '../fixtures.ts'

const upload = (p: Partial<UploadTask>) => uploadsStore.setState({ tasks: [p as UploadTask] })
const go = (path: string) => history.replaceState(null, '', path)

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  go('/')
})
afterEach(() => {
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  uploadsStore.setState({ tasks: [] })
  editorStore.getState().unload()
  document.body.innerHTML = ''
  go('/')
})

describe('automatic updates', () => {
  it('applies on an idle Home or Settings, after the last touch', () => {
    const run = vi.fn<() => void>()
    applyWhenIdle({ run, reloads: false })
    vi.advanceTimersByTime(QUIET_MS - 1)
    document.dispatchEvent(new Event('pointerdown'))
    vi.advanceTimersByTime(QUIET_MS - 1)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(QUIET_MS * 3)
    expect(run).toHaveBeenCalledOnce()
  })

  it('waits in the editor and applies once back on Home', () => {
    const run = vi.fn<() => void>()
    go('/p/p1')
    applyWhenIdle({ run, reloads: false })
    vi.advanceTimersByTime(QUIET_MS * 5)
    expect(run).not.toHaveBeenCalled()
    document.dispatchEvent(new Event('pointerdown'))
    go('/')
    vi.advanceTimersByTime(QUIET_MS)
    expect(run).toHaveBeenCalledOnce()
  })

  it('waits for an upload and applies when it is done', () => {
    const run = vi.fn<() => void>()
    upload({ status: 'uploading' })
    applyWhenIdle({ run, reloads: false })
    vi.advanceTimersByTime(QUIET_MS * 2)
    expect(run).not.toHaveBeenCalled()
    upload({ status: 'done' })
    vi.advanceTimersByTime(QUIET_MS)
    expect(run).toHaveBeenCalledOnce()
  })

  it('reloads a build at most once', () => {
    const run = vi.fn<() => void>()
    applyWhenIdle({ run, reloads: true })
    vi.advanceTimersByTime(QUIET_MS)
    applyWhenIdle({ run, reloads: true })
    vi.advanceTimersByTime(QUIET_MS)
    expect(run).toHaveBeenCalledOnce()
  })

  it('never reloads over something the user would lose', () => {
    expect(canReloadNow()).toBe(true)
    for (const path of ['/p/p1', '/?autoedit=1', '/exports', '/pair', '/share-target']) {
      go(path)
      expect({ path, ok: canReloadNow() }).toEqual({ path, ok: false })
    }
    go('/settings')
    expect(canReloadNow()).toBe(true)
    document.body.innerHTML = '<div role="dialog"></div>'
    expect(canReloadNow()).toBe(false)
    document.body.innerHTML = '<input>'
    document.querySelector('input')!.focus()
    expect(canReloadNow()).toBe(false)
    document.body.innerHTML = ''
    upload({ status: 'error', retryable: true })
    expect(canReloadNow()).toBe(false)
    uploadsStore.setState({ tasks: [] })
    editorStore.getState().load(makeProject(), [])
    expect(canReloadNow()).toBe(false)
    editorStore.getState().unload()
    const release = holdUpdate()
    expect(canReloadNow()).toBe(false)
    release()
    release()
    expect(canReloadNow()).toBe(true)
  })

  it('holds while the system photo picker is open', () => {
    const stop = watchFilePickers()
    document.body.innerHTML = '<input type="file">'
    const input = document.querySelector('input')!
    for (const end of ['change', 'cancel']) {
      input.dispatchEvent(new Event('click', { bubbles: true }))
      input.dispatchEvent(new Event('click', { bubbles: true }))
      expect(canReloadNow()).toBe(false)
      input.dispatchEvent(new Event(end, { bubbles: true }))
      expect(canReloadNow()).toBe(true)
    }
    stop()
  })
})

it('spots an app installed from an address that only works at home', () => {
  const remote = { url: 'https://pc.tail1.ts.net:8443', remote: true }
  const at = (u: string) => new URL(u)
  expect(isHomeOnly(remote, at('https://192.168.0.4:8443'))).toBe(true)
  expect(isHomeOnly(remote, at('https://pc.tail1.ts.net:8443'))).toBe(false)
  expect(isHomeOnly(remote, at('https://localhost:8443'))).toBe(false)
  expect(isHomeOnly({ ...remote, remote: false }, at('https://192.168.0.4:8443'))).toBe(false)
})
