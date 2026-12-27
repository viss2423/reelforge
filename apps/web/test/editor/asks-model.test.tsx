/** The language model is only loaded ahead for a reel that will ask it something. */
import { sec, type MediaClip } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { AutoEditCard, autoEditChoice } from '@/editor/panels/ai/AiAssistant.tsx'
import { asksLanguageModel } from '@/editor/panels/ai/autoedit/model.ts'
import { editorStore } from '@/state/editorStore.ts'
import { makeProject, videoClip } from '../fixtures.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  [false, { vibe: 'energetic', footage: false, photos: 12 }],
  [false, { vibe: 'natural', footage: false, photos: 12, topic: 'our trip' }],
  [false, { vibe: 'energetic', footage: false, photos: 0 }],
  [true, { vibe: 'energetic', footage: false, photos: 12, topic: 'our trip' }],
  [true, { vibe: 'energetic', footage: false, photos: 12, trendHook: 'wait for it' }],
  [true, { vibe: 'energetic', footage: false, photos: 2 }],
  [true, { vibe: 'energetic', footage: true, photos: 0 }],
  [true, { vibe: 'natural', footage: true, photos: 0, topic: 'our trip' }],
  [false, { vibe: 'natural', footage: true, photos: 0 }],
])('%s for %o', (asks, o) => expect(asksLanguageModel(o)).toBe(asks))

it.each([
  ['image', 0],
  ['video', 1],
] as const)('a styled reel of %s clips', async (type, times) => {
  const warm = vi.spyOn(api, 'warmAi').mockResolvedValue()
  const clips = [0, 1, 2, 3].map(
    (i) => ({ ...videoClip(sec(i), sec(1), { id: `c${i}`, assetId: `a${i}` }), type }) as MediaClip,
  )
  editorStore.getState().load(makeProject({ tracks: [{ id: 'main', kind: 'main', clips }] }), [])
  autoEditChoice.setState({ vibe: 'energetic' })
  const client = createQueryClient()
  client.setQueryData(qk.system, { tools: {}, llm: { installed: true } })
  render(
    <QueryClientProvider client={client}>
      <AutoEditCard />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(warm).toHaveBeenCalledTimes(times))
})
