/** A part of the app that the host no longer has: reload into the build it serves, once. */
import { render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { reloadForMissingFile } from '@/app/missingFile.ts'
import { RouteError } from '@/app/RouteError.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { keepUnsentWords } from '@/state/unsentWords.ts'
import { uploadsStore, type UploadTask } from '@/state/uploads.ts'
import { makeProject } from '../fixtures.ts'

const chrome = new TypeError(
  'Failed to fetch dynamically imported module: https://host/assets/Editor-abc.js',
)
const safari = new TypeError('Importing a module script failed.')
const html = new TypeError("'text/html' is not a valid JavaScript MIME type.")

const load = (err: unknown, served: () => Promise<string | undefined>) => {
  const reload = vi.fn<() => void>()
  return reloadForMissingFile(err, { served, mine: 'old', reload }).then((said) => {
    expect(reload).toHaveBeenCalledTimes(said ? 1 : 0)
    return said
  })
}

const newer = async () => 'new'

beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, '', '/p/p1')
})
afterEach(() => {
  vi.restoreAllMocks()
  uploadsStore.setState({ tasks: [] })
  editorStore.getState().unload()
  history.replaceState(null, '', '/')
})

it.each([chrome, safari, html])('reloads into the build the host serves: %s', async (err) => {
  expect(await load(err, async () => 'new')).toBe(true)
})

it('reloads once for a build, and again for the next one', async () => {
  expect(await load(chrome, async () => 'new')).toBe(true)
  expect(await load(chrome, async () => 'new')).toBe(false)
  expect(await load(chrome, async () => 'newer')).toBe(true)
})

it('does not reload for the same build, without an answer, or for other errors', async () => {
  expect(await load(chrome, async () => 'old')).toBe(false)
  expect(await load(chrome, () => Promise.reject(new Error('offline')))).toBe(false)
  expect(await load(new Error('x is undefined'), async () => 'new')).toBe(false)
})

it('waits for the user while photos are being sent', async () => {
  uploadsStore.setState({ tasks: [{ status: 'uploading' } as UploadTask] })
  expect(await load(chrome, newer)).toBe(false)
  uploadsStore.setState({ tasks: [{ status: 'done' } as UploadTask] })
  expect(await load(chrome, newer)).toBe(true)
})

it.each(['pending', 'saving', 'offline', 'error'] as const)(
  'waits for the user while an edit is not on the host yet: %s',
  async (status) => {
    editorStore.getState().load(makeProject({ id: 'p1' }), [])
    editorStore.setState((s) => ({ sync: { ...s.sync, status } }))
    expect(await load(chrome, newer)).toBe(false)
    editorStore.setState((s) => ({ sync: { ...s.sync, status: 'saved' } }))
    expect(await load(chrome, newer)).toBe(true)
  },
)

it('waits for the user while words for this reel are typed and not sent', async () => {
  keepUnsentWords('p1', 'make it slower')
  expect(await load(chrome, newer)).toBe(false)
  keepUnsentWords('p1', '')
  expect(await load(chrome, newer)).toBe(true)
})

it('stays on the address it is at: the same reel and screen', async () => {
  history.replaceState(null, '', '/p/p1?panel=chat')
  expect(await load(chrome, newer)).toBe(true)
  expect(location.pathname + location.search).toBe('/p/p1?panel=chat')
})

it('shows the error, never an empty page, when a reload would not help', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const health = vi.spyOn(api, 'health').mockRejectedValue(new Error('offline'))
  const router = createMemoryRouter([
    {
      path: '/',
      errorElement: <RouteError />,
      hydrateFallbackElement: <p>loading</p>,
      lazy: () => Promise.reject(chrome),
    },
  ])
  render(<RouterProvider router={router} />)
  await screen.findByText('Something went wrong')
  screen.getByRole('button', { name: 'Reload' })
  expect(health).toHaveBeenCalledTimes(1)
})
