import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { SocketState } from '@/api/index.ts'
import { keepLostPictures } from '@/app/lostPictures.ts'

afterEach(cleanup)

/** What the lists do: a picture that failed makes room for a placeholder. */
function Tile() {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <b>nothing</b>
  ) : (
    <img src="/api/a/poster" alt="" onError={() => setFailed(true)} />
  )
}

it('asks again for a picture that did not arrive while the computer was away', () => {
  let back: ((silent: boolean) => void) | undefined
  const socket = {
    state: 'closed' as SocketState,
    onReconnect: (cb: (silent: boolean) => void) => {
      back = cb
      return () => undefined
    },
  }
  const stop = keepLostPictures(socket)
  const { container } = render(<Tile />)
  const img = container.querySelector('img')!
  const asked: string[] = []
  new MutationObserver((all) => asked.push(...all.map(() => 'again'))).observe(img, {
    attributeFilter: ['src'],
  })
  fireEvent.error(img)
  expect(container.querySelector('img')).toBe(img)
  expect(img.style.visibility).toBe('hidden')

  socket.state = 'open'
  act(() => back!(false))
  expect(img.style.visibility).toBe('')
  return Promise.resolve().then(() => {
    expect(asked).toEqual(['again'])
    // Broken with the computer there: the screen decides, as before.
    fireEvent.error(img)
    expect(container.querySelector('img')).toBeNull()
    stop()
  })
})
