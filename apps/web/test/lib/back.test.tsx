/** The back gesture with a sheet open: the sheet closes, the page stays. */
import { act, cleanup, render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it } from 'vitest'
import { Sheet } from '@/components/Sheet.tsx'
import { installBack } from '@/lib/back.ts'

let uninstall = () => undefined as void
const page: { set: (name: 'one' | 'two', open: boolean) => void } = { set: () => undefined }
let locked = false

function Page() {
  const [open, setOpen] = useState({ one: false, two: false })
  const set = (name: 'one' | 'two', v: boolean) => setOpen((o) => ({ ...o, [name]: v }))
  useEffect(() => {
    page.set = set
  })
  return (
    <>
      <Sheet open={open.one} onClose={() => set('one', false)} title="One" dismissible={!locked}>
        <span />
      </Sheet>
      <Sheet open={open.two} onClose={() => set('two', false)} title="Two">
        <span />
      </Sheet>
      <output>{Object.entries(open).flatMap(([k, v]) => (v ? [k] : []))}</output>
    </>
  )
}

const start = async () => {
  uninstall = installBack(() => router.state.location.key)
  const router = createBrowserRouter([
    { path: '/', element: 'home' },
    { path: '/other', element: 'other' },
    { path: '*', element: <Page /> },
  ])
  const { container } = render(<RouterProvider router={router} />)
  await act(() => router.navigate('/'))
  await act(() => router.navigate('/p/1'))
  const back = () =>
    act(async () => {
      history.back()
      await new Promise((r) => setTimeout(r, 60))
    })
  const open = (name: 'one' | 'two', v = true) => act(async () => page.set(name, v))
  return { router, back, open, shown: () => container.querySelector('output')?.textContent }
}

const at = () => location.pathname

afterEach(() => {
  uninstall()
  cleanup()
  locked = false
})

it('closes the sheet on top first, then the one under it, then leaves', async () => {
  const p = await start()
  await p.open('one')
  await p.open('two')
  expect(p.shown()).toBe('onetwo')
  await p.back()
  expect([p.shown(), at()]).toEqual(['one', '/p/1'])
  await p.back()
  expect([p.shown(), at()]).toEqual(['', '/p/1'])
  await p.back()
  expect(at()).toBe('/')
})

it('one back leaves the page after sheets were closed by hand', async () => {
  const p = await start()
  for (const name of ['one', 'two', 'one'] as const) {
    await p.open(name)
    await p.open(name, false)
  }
  await p.back()
  expect(at()).toBe('/')
})

it('a navigation right after closing a sheet is kept, and back returns to the page', async () => {
  const p = await start()
  await p.open('one')
  await act(async () => {
    page.set('one', false)
    await p.router.navigate('/other')
  })
  await act(() => new Promise((r) => setTimeout(r, 60)))
  expect(at()).toBe('/other')
  await p.back()
  expect([p.shown(), at()]).toEqual(['', '/p/1'])
  await p.back()
  expect(at()).toBe('/')
})

it('a sheet that may not be closed now stays, and so does the page', async () => {
  locked = true
  const p = await start()
  await p.open('one')
  await p.back()
  await p.back()
  expect([p.shown(), at()]).toEqual(['one', '/p/1'])
})
