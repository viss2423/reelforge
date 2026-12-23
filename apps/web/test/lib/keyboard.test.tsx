import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { useAppHeight, useKeyboardOpen } from '@/lib/keyboard.ts'

/** iOS: `innerHeight` stays, the visual viewport shrinks. */
const vv = Object.assign(new EventTarget(), { height: 900, offsetTop: 0, scale: 1 })
const root = document.documentElement
let field: HTMLInputElement

beforeAll(() => {
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true })
})
beforeEach(() => {
  vv.height = 900
  field = document.body.appendChild(document.createElement('input'))
})
afterEach(() => field.remove())

const hook = () => renderHook(() => ({ open: useKeyboardOpen(), height: useAppHeight() }))
const viewport = (height: number) =>
  act(() => {
    vv.height = height
    vv.dispatchEvent(new Event('resize'))
  })

it('sizes the app to the part above an iPhone keyboard, and back', async () => {
  const { result } = hook()
  expect(result.current).toEqual({ open: false, height: 900 })
  act(() => field.focus())
  viewport(520)
  expect(result.current).toEqual({ open: true, height: 520 })
  expect(root.style.getPropertyValue('--rf-app-h')).toBe('520px')
  // Blur wins at once, even while the visual viewport still reports the old height.
  await act(async () => field.blur())
  expect(result.current).toEqual({ open: false, height: 900 })
  expect(root.hasAttribute('data-keyboard')).toBe(false)
  expect(root.style.getPropertyValue('--rf-app-h')).toBe('')
})

it('ignores a pinch zoom, collapsing browser bars and fields without a keyboard', () => {
  const { result } = hook()
  act(() => field.focus())
  vv.scale = 1.5
  viewport(600)
  expect(result.current.open).toBe(false)
  vv.scale = 1
  viewport(840)
  expect(result.current.open).toBe(false)
  act(() => {
    field.type = 'checkbox'
  })
  viewport(520)
  expect(result.current.open).toBe(false)
  vi.restoreAllMocks()
})
