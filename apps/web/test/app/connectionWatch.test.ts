import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { api, events, type SocketState } from '@/api/index.ts'
import {
  API_FAILURES,
  ConnectionWatch,
  FailureWatch,
  OFFER_INTERVAL_MS,
  SOCKET_FAILURES,
  tellUpdate,
  UPDATE_QUIET_MS,
} from '@/app/connectionWatch.ts'
import { Toaster } from '@/components/Toast.tsx'

describe('FailureWatch', () => {
  it('offers the check after consecutive unanswered requests, at most every few minutes', () => {
    let now = 0
    const offer = vi.fn<(reason: 'api' | 'socket') => void>()
    const w = new FailureWatch(offer, () => now)
    for (let i = 0; i < API_FAILURES - 1; i++) w.api(false)
    w.api(true) // any answer resets the streak
    for (let i = 0; i < API_FAILURES - 1; i++) w.api(false)
    expect(offer).not.toHaveBeenCalled()
    w.api(false)
    expect(offer).toHaveBeenCalledWith('api')
    for (let i = 0; i < API_FAILURES * 3; i++) w.api(false)
    expect(offer).toHaveBeenCalledTimes(1)
    now += OFFER_INTERVAL_MS
    for (let i = 0; i < API_FAILURES; i++) w.api(false)
    expect(offer).toHaveBeenCalledTimes(2)
  })

  it('counts socket connects that never opened, not drops of open sockets', () => {
    const offer = vi.fn<(reason: 'api' | 'socket') => void>()
    const w = new FailureWatch(offer, () => 0)
    // Open, then dropped (server restart): not a failure.
    w.socket('connecting')
    w.socket('open')
    w.socket('closed')
    for (let i = 0; i < SOCKET_FAILURES - 1; i++) {
      w.socket('connecting')
      w.socket('closed')
    }
    expect(offer).not.toHaveBeenCalled()
    w.socket('connecting')
    w.socket('closed')
    expect(offer).toHaveBeenCalledWith('socket')
  })

  it('stays quiet while the device is offline', () => {
    const offer = vi.fn<(reason: 'api' | 'socket') => void>()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const w = new FailureWatch(offer, () => 0)
    for (let i = 0; i < API_FAILURES * 2; i++) w.api(false)
    expect(offer).not.toHaveBeenCalled()
  })
})

it('says in plain words that the computer is away, until it is back', () => {
  const heard: ((s: SocketState) => void)[] = []
  vi.spyOn(events, 'onState').mockImplementation((cb) => {
    heard.push(cb)
    return () => undefined
  })
  render(createElement(MemoryRouter, {}, createElement(ConnectionWatch), createElement(Toaster)))
  const away = () => {
    act(() => {
      for (let i = 0; i < API_FAILURES; i++) api.onNetwork!(false)
    })
  }
  away()
  screen.getByText("Can't reach your computer")
  screen.getByText('Trying again.')
  screen.getByRole('button', { name: 'Check' })
  act(() => {
    for (const cb of heard) cb('open')
  })
  expect(screen.queryByText('Trying again.')).toBeNull()
  cleanup()
  vi.restoreAllMocks()
})

describe('an update of the host', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('is told only when it takes a moment, and is gone by itself', () => {
    vi.useFakeTimers()
    let on: ((s: SocketState) => void) | undefined
    const socket = {
      updating: false,
      onState: (cb: (s: SocketState) => void) => {
        on = cb
        return () => undefined
      },
    }
    const say = (state: SocketState, updating: boolean): void => {
      act(() => {
        socket.updating = updating
        on!(state)
      })
    }
    const stop = tellUpdate(socket)
    render(createElement(Toaster))
    const pass = (ms: number): void => {
      act(() => {
        vi.advanceTimersByTime(ms)
      })
    }

    say('closed', true)
    pass(UPDATE_QUIET_MS - 100)
    say('open', false)
    pass(10_000)
    expect(screen.queryByText('Updating')).toBeNull()

    say('closed', true)
    pass(UPDATE_QUIET_MS)
    say('connecting', true)
    screen.getByText('Updating')
    pass(5_000)
    expect(screen.getAllByText('Updating')).toHaveLength(1)
    say('open', false)
    expect(screen.queryByText('Updating')).toBeNull()

    // It never came back: the usual words about a lost computer take over.
    say('closed', true)
    pass(UPDATE_QUIET_MS)
    socket.updating = false
    pass(1_000)
    expect(screen.queryByText('Updating')).toBeNull()
    stop()
  })
})
