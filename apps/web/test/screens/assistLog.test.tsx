/** Settings → Advanced → "Requests the AI couldn't do": list, empty state, Clear, older host. */
import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '@/api/index.ts'
import { createQueryClient } from '@/api/queries.ts'
import type { AssistLogEntry } from '@/api/schemas.ts'
import { AssistLog } from '@/screens/settings/AssistLog.tsx'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(title: string) => number>(), {
    error: vi.fn<(title: string, description?: string) => number>(),
    success: vi.fn<(title: string) => number>(),
  }),
}))

const entries: AssistLogEntry[] = [
  {
    at: new Date().toISOString(),
    surface: 'chat',
    request: 'make the sky purple',
    intents: [],
    outcome: 'not_understood',
    ranker: 'llm',
  },
  {
    at: new Date().toISOString(),
    surface: 'ask',
    request: 'film look',
    intents: ['cinematic'],
    outcome: 'undone',
    ranker: 'keywords',
  },
]

const renderLog = () =>
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AssistLog />
    </QueryClientProvider>,
  )

afterEach(() => vi.restoreAllMocks())

describe('AssistLog settings section', () => {
  it('lists the logged requests and clears them', async () => {
    vi.spyOn(api, 'assistLog').mockResolvedValue({ entries })
    const clear = vi.spyOn(api, 'clearAssistLog').mockResolvedValue()
    renderLog()
    const list = await screen.findByTestId('assist-log')
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]!.textContent).toMatch(/make the sky purple/)
    expect(items[0]!.textContent).toMatch(/Chat · Not understood · AI model/)
    expect(items[1]!.textContent).toMatch(/Ask to edit · Undone \(cinematic\) · keywords/)
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(clear).toHaveBeenCalledOnce())
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  })

  it('says so quietly when the computer has no learning log yet (older host)', async () => {
    vi.spyOn(api, 'assistLog').mockRejectedValue(new ApiError(404, 'not found'))
    renderLog()
    expect(await screen.findByText(/Update the computer/)).toBeTruthy()
  })
})
