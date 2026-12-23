/** "Try another" is offered only while it can be used without losing a later edit. */
import { cleanup, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { AutoEditResultBar } from '@/editor/chat/AutoEditResult.tsx'
import type { AutoEditResult } from '@/editor/panels/ai/autoedit/flow.ts'
import { autoEditSessions } from '@/editor/panels/ai/autoedit/session.ts'
import { editorStore } from '@/state/editorStore.ts'
import { makeProject } from '../fixtures.ts'

afterEach(() => {
  cleanup()
  autoEditSessions.setState({ session: null })
})

it('hides after a later edit and comes back when that is undone', () => {
  const s = editorStore.getState()
  s.load(makeProject({ id: 'p1' }))
  const name = (label: string) =>
    s.dispatch(label, (d) => {
      d.name = label
    })
  name('Auto edit')
  const music = (id: string) => ({ id, title: id })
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
