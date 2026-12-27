/** Clips that did not arrive are said, and can be added, until they are here or let go. */
import type { ReelStatus } from '@reelforge/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { ImportBar } from '@/editor/ImportBar.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel, reelsStore } from '@/state/reels.ts'
import { resetUploadsForTests, uploadsStore } from '@/state/uploads.ts'
import { makeProject } from '../fixtures.ts'

const reel = (state: ReelStatus['state'], missing: number[]): ReelStatus => ({
  projectId: 'p1',
  run: 'r1',
  state,
  message: '',
  progress: 0,
  clips: { there: 8 - missing.length, of: 8, missing },
  since: '2026-01-01T00:00:00Z',
})

beforeEach(() => {
  resetUploadsForTests({ upload: () => new Promise(() => {}) } as never)
  editorStore.getState().load(makeProject({ id: 'p1' }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  reelsStore.setState({}, true)
  editorStore.getState().unload()
})

it('a reel made without a clip says so, takes it with one tap, or does without', async () => {
  const more = vi.spyOn(api, 'addReelClips').mockResolvedValue([])
  const action = vi.spyOn(api, 'reelAction').mockResolvedValue(undefined)
  render(<ImportBar />)
  for (const state of ['waiting', 'working', 'ready'] as const) {
    act(() => noteReel(reel(state, [3])))
    expect(screen.getByRole('alert').textContent).toContain('1 clip did not arrive')
  }
  fireEvent.click(screen.getByRole('button', { name: 'Go on without them' }))
  expect(action).toHaveBeenCalledWith('p1', 'go')

  const file = new File(['x'], 'x.jpg', { type: 'image/jpeg' })
  await act(async () => {
    fireEvent.change(screen.getByTestId('import-again'), { target: { files: [file] } })
  })
  // The host is told first: it waits for the clip again.
  expect(more).toHaveBeenCalledWith('p1', 0)
  await vi.waitFor(() => expect(uploadsStore.getState().tasks[0]?.slot).toBe(3))
  // Not waiting yet: said here. Waiting: the picture says it.
  expect(screen.getByTestId('import-bar').textContent).toContain('Adding your clips')
  act(() => noteReel(reel('waiting', [3])))
  expect(screen.queryByTestId('import-bar')).toBeNull()
  // The last one is in, and the edit begins before this phone knows that it was the last.
  act(() => noteReel(reel('working', [])))
  expect(screen.queryByTestId('import-bar')).toBeNull()
})
