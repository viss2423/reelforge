/** "Try another" is offered only while it can be used without losing a later edit. */
import { cleanup, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { AutoEditResultBar, AutoEditSummary } from '@/editor/chat/AutoEditResult.tsx'
import type { AutoEditResult } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions } from '@/editor/panels/ai/autoedit/session.ts'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel, reelsStore } from '@/state/reels.ts'
import { makeProject } from '../fixtures.ts'

afterEach(() => {
  cleanup()
  autoEditSessions.setState({ session: null })
  reelsStore.setState({}, true)
})

const music = (id: string) => ({ id, title: id })
const finished = () =>
  autoEditSessions.setState({
    session: {
      projectId: 'p1',
      active: 0,
      result: {
        style: 'natural',
        variants: [],
        notes: [],
        assets: {},
        music: { id: 'm1', title: 'm1', imported: true },
        musicChoices: [music('m1'), music('m2')],
      } as unknown as AutoEditResult,
    },
  })

it('says first that clips are missing, until the creator has gone on with the reel', () => {
  const open = (revision: number) =>
    act(() => editorStore.getState().load(makeProject({ id: 'p1', revision })))
  const ready = {
    projectId: 'p1',
    run: 'r1',
    state: 'ready',
    message: '2 clips could not be read',
    progress: 1,
    revision: 4,
    since: '2026-01-01T00:00:00Z',
  } as const
  open(4)
  finished()
  noteReel({ ...ready, clips: { there: 5, of: 5, missing: [], lost: 2 } })
  render(<AutoEditSummary />)
  expect(screen.getByRole('status').textContent).toBe('2 clips could not be read')
  open(5)
  finished()
  expect(screen.getByRole('status').textContent).toContain('Natural')
  open(4)
  act(() => noteReel({ ...ready, clips: { there: 5, of: 5, missing: [] } }))
  expect(screen.getByRole('status').textContent).toContain('Natural')
})

it('hides after a later edit and comes back when that is undone', () => {
  const s = editorStore.getState()
  s.load(makeProject({ id: 'p1' }))
  const name = (label: string) =>
    s.dispatch(label, (d) => {
      d.name = label
    })
  name('Auto edit')
  finished()
  render(<AutoEditResultBar />)
  const offered = () => [
    !!screen.queryByTestId('autoedit-another-bar'),
    !!screen.queryByTestId('autoedit-swap-song'),
  ]
  expect(offered()).toEqual([true, true])
  act(() => name('Add text'))
  expect(offered()).toEqual([false, false])
  expect(screen.getByTestId('autoedit-result')).toBeTruthy()
  act(() => s.undo())
  expect(offered()).toEqual([true, true])
})
