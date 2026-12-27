/**
 * The reel chat as a phone shows it: docked under the preview with the composer in view and
 * the tool rail stepped aside, chips about the selection, and a one-tap way to the tool when
 * chat can't do an ask.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Profiler, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { resetChatForTests } from '@/editor/chat/chat.ts'
import { ShotStrip } from '@/editor/chat/ShotStrip.tsx'
import { modeStore, setEditorMode } from '@/editor/mode.ts'
import { ToolPanels } from '@/editor/panels/index.tsx'
import { mainMediaClips } from '@/editor/panels/model/draft.ts'
import { ROOT_PANEL } from '@/editor/panels/panelIds.ts'
import { editorStore } from '@/state/editorStore.ts'
import { packsFixture, richAssets, richProject } from './panels/helpers.ts'

const s = () => editorStore.getState()

const wrap = (ui: ReactNode) => {
  const qc = createQueryClient()
  qc.setQueryData(qk.packs, packsFixture())
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  resetChatForTests()
  s().load(richProject(), Object.values(richAssets()))
  vi.spyOn(api, 'chat').mockResolvedValue({ messages: [] })
  vi.spyOn(api, 'appendChat').mockImplementation(async (_p, messages) => ({
    messages: messages.map((m, i) => ({
      ...m,
      id: m.id ?? `m${i}-${Math.random().toString(36).slice(2)}`,
      createdAt: m.createdAt ?? new Date().toISOString(),
    })),
  }))
  vi.spyOn(api, 'logAssist').mockImplementation(async () => {
    throw new Error('offline')
  })
})

afterEach(() => {
  s().unload()
  vi.restoreAllMocks()
})

describe('reel chat on a phone', () => {
  it('docks with its composer, hides the rail, and closes from its header', async () => {
    act(() => s().setActivePanel(ROOT_PANEL.chat))
    wrap(<ToolPanels variant="mobile" />)
    const dock = await screen.findByRole('dialog', { name: 'Reel chat' })
    expect(within(dock).getByTestId('chat-input')).toBeTruthy()
    expect(within(dock).getByTestId('chat-send')).toBeTruthy()
    // The composer needs the room: no tool rail under the chat.
    expect(screen.queryByRole('toolbar', { name: 'Tools' })).toBeNull()
    fireEvent.click(within(dock).getByRole('button', { name: 'Close chat' }))
    expect(s().activePanel).toBeNull()
    expect(screen.getByRole('toolbar', { name: 'Tools' })).toBeTruthy()
  })

  it('suggests asks about the selected text first', async () => {
    act(() => {
      s().select(['txt'])
      s().setActivePanel(ROOT_PANEL.chat)
    })
    wrap(<ToolPanels variant="mobile" />)
    const chips = await screen.findAllByTestId('chat-suggestion')
    expect(chips[0]?.textContent).toBe('Move “Hello” to the top')
    expect((screen.getByTestId('chat-input') as HTMLInputElement).placeholder).toMatch(/this text/)
  })

  it('offers the tool when chat cannot do an ask, one tap away', async () => {
    act(() => s().setActivePanel(ROOT_PANEL.chat))
    wrap(<ToolPanels variant="mobile" />)
    fireEvent.change(await screen.findByTestId('chat-input'), {
      target: { value: 'add a sticker' },
    })
    fireEvent.click(screen.getByTestId('chat-send'))
    const reply = await screen.findByTestId('chat-reply')
    expect(reply.getAttribute('data-error')).toBe('true')
    const open = await within(reply).findByTestId('chat-alternative')
    expect(open.textContent).toBe('Open Stickers')
    fireEvent.click(open)
    await waitFor(() => expect(s().activePanel).toBe(ROOT_PANEL.stickers))
  })
})

describe('AI mode', () => {
  it('a shot is picked with a tap and let go with another', () => {
    wrap(<ShotStrip />)
    const shots = screen.getAllByRole('button', { name: /^Shot / })
    expect(shots.length).toBeGreaterThan(1)
    fireEvent.click(shots[1]!)
    expect(s().selection.clipIds).toHaveLength(1)
    expect(shots[1]!.getAttribute('aria-pressed')).toBe('true')
    expect(s().playhead).toBeGreaterThan(0)
    fireEvent.click(shots[1]!)
    expect(s().selection.clipIds).toEqual([])
  })

  it('marks the shot that plays without drawing the strip again, and jumps only when it must', () => {
    const drawn = vi.fn<() => void>()
    // Tiles of 60 px in a row that shows one of them.
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return 60 * [...(this.parentElement?.children ?? [])].indexOf(this)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(60)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
    act(() => {
      s().clearSelection()
      s().setPlayhead(0)
    })
    wrap(
      <Profiler id="strip" onRender={drawn}>
        <ShotStrip />
      </Profiler>,
    )
    const shots = screen.getAllByRole('button', { name: /^Shot / })
    const row = screen.getByTestId('shot-strip')
    const move = vi.spyOn(row, 'scrollTo').mockImplementation(() => undefined)
    const now = (): number[] =>
      shots.flatMap((x, i) => (x.getAttribute('aria-current') === 'time' ? [i] : []))
    expect(now()).toEqual([0])
    act(() => s().setPlaying(true))
    drawn.mockClear()
    const starts = mainMediaClips(s().project!).map((c) => c.start)
    act(() => s().setPlayhead(starts[1]! - 1, 'engine'))
    expect(move).not.toHaveBeenCalled()
    act(() => s().setPlayhead(starts[1]! + 1, 'engine'))
    expect(now()).toEqual([1])
    expect(move.mock.calls).toEqual([[{ left: 60, top: 0, behavior: 'instant' }]])
    // Out of sight on the left, then on the right, then in sight: marked, not moved.
    row.scrollLeft = 20
    act(() => s().setPlayhead(starts[0]! + 1, 'engine'))
    row.scrollLeft = 0
    act(() => s().setPlayhead(starts[1]! + 1, 'engine'))
    act(() => s().setPlayhead(starts[0]! + 1, 'engine'))
    expect(now()).toEqual([0])
    expect(move).toHaveBeenCalledTimes(3)
    expect(drawn).not.toHaveBeenCalled()
    act(() => s().setPlaying(false))
    vi.restoreAllMocks()
  })

  it('the mode is remembered on the device', () => {
    setEditorMode('pro')
    expect([modeStore.getState().mode, localStorage.getItem('rf.editorMode')]).toEqual([
      'pro',
      'pro',
    ])
    setEditorMode('ai')
    expect(localStorage.getItem('rf.editorMode')).toBe('ai')
  })
})
