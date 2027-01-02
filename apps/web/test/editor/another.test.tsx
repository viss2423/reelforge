/** "Try another" is offered only while it can be used without losing a later edit. */
import { cleanup, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import * as screenSize from '@/lib/useMediaQuery.ts'
import { AutoEditResultBar, AutoEditSummary } from '@/editor/chat/AutoEditResult.tsx'
import type { AutoEditResult } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions } from '@/editor/panels/ai/autoedit/session.ts'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel, reelsStore } from '@/state/reels.ts'
import { makeAsset, makeProject, videoClip } from '../fixtures.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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

it.each([true, false])('explains a short reel until the next manual edit (phone %s)', (phone) => {
  vi.spyOn(screenSize, 'useIsPhone').mockReturnValue(phone)
  const s = editorStore.getState()
  const ten = 10_000_000
  const clips = [videoClip(0, ten), videoClip(ten, ten, { assetId: 'a2' })]
  s.load(makeProject({ tracks: [{ kind: 'main', clips }] }))
  s.dispatch('Auto edit', (d) => {
    d.name = 'Two videos'
  })
  finished()
  const session = autoEditSessions.getState().session!
  autoEditSessions.setState({
    session: {
      ...session,
      result: {
        ...session.result,
        variants: [
          {
            id: 'one',
            label: 'One',
            duration: 2 * ten,
            plan: {
              moments: [],
              creative: { style: 'natural', seed: 1, target: 6 * ten },
            },
          },
        ],
        assets: {
          a1: makeAsset({ id: 'a1', duration: ten }),
          a2: makeAsset({ id: 'a2', duration: ten }),
        },
      },
    },
  })
  render(<AutoEditResultBar />)
  expect(screen.getByRole('status').textContent).toContain('20 s of footage')
  expect(screen.getByRole('status').textContent).toContain('60 s')
  act(() =>
    s.dispatch('Rename', (d) => {
      d.name = 'New version'
    }),
  )
  expect(screen.queryByText(/20 s of footage/)).toBeNull()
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
