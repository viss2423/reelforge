import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/index.ts'
import { createQueryClient } from '@/api/queries.ts'
import { ProjectCard } from '@/screens/home/ProjectCard.tsx'

const date = '2026-01-01T00:00:00.000Z'
const open = () => {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ProjectCard
          project={{ id: 'p1', name: 'Trip', duration: 0, createdAt: date, updatedAt: date }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByLabelText('Options for Trip'))
  fireEvent.click(screen.getByText('Delete…'))
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('requires a fresh tap after reconnecting and preserves the media choice', async () => {
  const remove = vi.spyOn(api, 'deleteProject').mockResolvedValue()
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const button = open()
  fireEvent.click(screen.getByTestId('delete-media'))
  online.mockReturnValue(false)
  act(() => {
    window.dispatchEvent(new Event('offline'))
  })
  expect(button.disabled).toBe(true)
  expect(screen.getByText(/Reconnect to your computer/)).toBeTruthy()
  fireEvent.click(button)
  online.mockReturnValue(true)
  act(() => {
    window.dispatchEvent(new Event('online'))
  })
  expect(remove).not.toHaveBeenCalled()
  expect(button.disabled).toBe(false)
  fireEvent.click(button)
  await waitFor(() => expect(remove).toHaveBeenCalledWith('p1', { media: 'unused' }))
})

it('explains an unconfirmed deletion when the reply is lost', async () => {
  const remove = vi.spyOn(api, 'deleteProject').mockRejectedValue(new ApiError(0, 'Load failed'))
  fireEvent.click(open())
  expect(await screen.findByText(/Check your reels/)).toBeTruthy()
  expect(remove).toHaveBeenCalledTimes(1)
})
