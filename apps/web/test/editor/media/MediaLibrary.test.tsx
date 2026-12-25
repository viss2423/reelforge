/** The media sheet: a tap adds one, "Select" adds several together. */
import { mainTrackLayout, sec, type Asset } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient, qk } from '@/api/queries.ts'
import { MediaLibrary } from '@/editor/media/MediaLibrary.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject, videoClip } from '../../fixtures.ts'

vi.mock('@/components/Toast.tsx', () => ({ toast: vi.fn<(m: string) => void>() }))

const assets: Asset[] = ['a', 'b', 'c', 'd'].map((id) =>
  makeAsset({ id, name: `${id}.mp4`, duration: sec(2) }),
)
const onAdded = vi.fn<() => void>()
const onMain = () =>
  mainTrackLayout(editorStore.getState().project!).map((e) => 'assetId' in e.clip && e.clip.assetId)

beforeEach(() => {
  onAdded.mockReset()
  editorStore.getState().load(
    makeProject({
      tracks: [
        { id: 'main', kind: 'main', clips: [videoClip(0, sec(2), { id: 'v', assetId: 'old' })] },
      ],
    }),
  )
  editorStore.getState().setPlayhead(sec(2))
  const qc = createQueryClient()
  qc.setQueryData(qk.assets, [
    ...assets,
    makeAsset({ id: 'w', name: 'w.mp4', duration: undefined }),
  ])
  render(
    <QueryClientProvider client={qc}>
      <MediaLibrary onAdded={onAdded} />
    </QueryClientProvider>,
  )
})
afterEach(cleanup)

const choose = (id: string) => fireEvent.click(screen.getByLabelText(`Choose ${id}.mp4`))

it('adds the chosen ones together, in the order they were tapped, as one undo step', () => {
  fireEvent.click(screen.getByTestId('library-select'))
  for (const id of ['c', 'a', 'b', 'd', 'b']) choose(id) // b is taken back
  choose('w') // still being processed: not chosen
  expect(onMain()).toEqual(['old'])
  expect(onAdded).not.toHaveBeenCalled()
  const button = screen.getByTestId('library-add-picked')
  expect(button.textContent).toBe('Add 3')
  fireEvent.click(button)
  expect(onMain()).toEqual(['old', 'c', 'a', 'd'])
  expect(onAdded).toHaveBeenCalledOnce()
  editorStore.getState().undo()
  expect(onMain()).toEqual(['old'])
})

it('a tap still adds one at once', () => {
  fireEvent.click(screen.getByLabelText('Add b.mp4 to timeline'))
  expect(onMain()).toEqual(['old', 'b'])
  expect(onAdded).toHaveBeenCalledOnce()
})

it('draws a large library a page at a time', () => {
  cleanup()
  const qc = createQueryClient()
  const many = Array.from({ length: 130 }, (_, i) => makeAsset({ id: `m${i}`, name: `m${i}.mp4` }))
  qc.setQueryData(qk.assets, many)
  render(
    <QueryClientProvider client={qc}>
      <MediaLibrary onAdded={onAdded} />
    </QueryClientProvider>,
  )
  expect(screen.getAllByTestId('media-item')).toHaveLength(60)
  fireEvent.click(screen.getByRole('button', { name: /^Show more/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Show more/ }))
  expect(screen.getAllByTestId('media-item')).toHaveLength(130)
  expect(screen.queryByRole('button', { name: /^Show more/ })).toBeNull()
})
