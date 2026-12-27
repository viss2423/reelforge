import type { MusicSearchQuery } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { createQueryClient } from '@/api/queries.ts'
import { SongList } from '@/editor/panels/root/SongList.tsx'

afterEach(() => vi.restoreAllMocks())

it('marks "New" only while nothing is typed, and goes back to it with one tap', async () => {
  const asked: Partial<MusicSearchQuery>[] = []
  vi.spyOn(api, 'musicSearch').mockImplementation((q) => {
    asked.push(q)
    return Promise.resolve({ tracks: [], warnings: [] })
  })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SongList onPick={() => undefined} />
    </QueryClientProvider>,
  )
  const kind = (name: string) => screen.getByRole('radio', { name })
  const words = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search music' })
  expect(kind('New').getAttribute('aria-checked')).toBe('true')

  // Words are looked for in all songs: no kind looks chosen.
  fireEvent.change(words, { target: { value: 'hindi' } })
  expect(kind('New').getAttribute('aria-checked')).toBe('false')
  await waitFor(() => expect(asked.at(-1)).toEqual({ q: 'hindi', limit: 25 }))

  // A kind that is chosen does narrow the search, so it stays marked.
  fireEvent.click(kind('Indian'))
  expect(kind('Indian').getAttribute('aria-checked')).toBe('true')
  await waitFor(() => expect(asked.at(-1)).toEqual({ q: 'hindi', genre: 'indian', limit: 25 }))

  fireEvent.click(kind('New'))
  expect(kind('New').getAttribute('aria-checked')).toBe('true')
  expect(words.value).toBe('')
})
