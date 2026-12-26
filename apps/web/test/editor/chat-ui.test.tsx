/**
 * The reel chat as a phone shows it: docked under the preview with the composer in view and
 * the tool rail stepped aside, chips about the selection, and a one-tap way to the tool when
 * chat can't do an ask.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/index.ts'
import { createQueryClient, qk } from '@/api/queries.ts'
import { resetChatForTests } from '@/editor/chat/chat.ts'
import { ShotStrip } from '@/editor/chat/ShotStrip.tsx'
import { modeStore, setEditorMode } from '@/editor/mode.ts'
import { ToolPanels } from '@/editor/panels/index.tsx'
import { ROOT_PANEL } from '@/editor/panels/panelIds.ts'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel, reelsStore } from '@/state/reels.ts'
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
  sessionStorage.clear()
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

it('says what a reel waits for that nobody sends, and makes it without', async () => {
  const go = vi.spyOn(api, 'reelAction').mockResolvedValue(undefined)
  const { id } = s().project!
  const fresh = (): void =>
    s().load(
      {
        ...richProject(),
        tracks: richProject()
          .tracks.filter((t) => t.kind === 'main')
          .map((t) => ({ ...t, clips: [] })),
        captions: undefined,
      },
      Object.values(richAssets()),
    )
  fresh()
  noteReel({
    projectId: id,
    run: 'r1',
    state: 'waiting',
    message: '',
    progress: 0,
    clips: { there: 8, of: 14, missing: [8, 9, 10, 11, 12, 13] },
    since: '2026-01-01T00:00:00Z',
  })
  act(() => s().setActivePanel(ROOT_PANEL.chat))
  wrap(<ToolPanels variant="mobile" />)
  expect((await screen.findByTestId('chat-waits')).textContent).toContain(
    'Your reel waits for 6 clips',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Make it without' }))
  expect(go).toHaveBeenCalledWith(id, 'go')
  // A reel that is there and only takes in a late photo does not wait. (Loading closes the chat.)
  const open = async (load: () => void): Promise<void> => {
    act(load)
    act(() => s().setActivePanel(ROOT_PANEL.chat))
    await screen.findByTestId('chat-input')
  }
  await open(() => s().load(richProject(), Object.values(richAssets())))
  expect(screen.queryByTestId('chat-waits')).toBeNull()
  await open(fresh)
  expect(screen.getByTestId('chat-waits')).toBeTruthy()
  act(() => reelsStore.setState({}, true))
  expect(screen.queryByTestId('chat-waits')).toBeNull()
})

describe('words typed and not sent', () => {
  it('are there again after the field was taken away, and gone once sent', async () => {
    act(() => s().setActivePanel(ROOT_PANEL.chat))
    const field = async () => (await screen.findByTestId('chat-input')) as HTMLTextAreaElement
    const before = wrap(<ToolPanels variant="mobile" />)
    fireEvent.change(await field(), { target: { value: 'make it slower at the end' } })
    before.unmount()
    const after = wrap(<ToolPanels variant="mobile" />)
    expect((await field()).value).toBe('make it slower at the end')
    fireEvent.click(screen.getByTestId('chat-send'))
    after.unmount()
    wrap(<ToolPanels variant="mobile" />)
    expect((await field()).value).toBe('')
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
