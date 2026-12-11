/**
 * Learning log hooks: the reel chat and the Ask bar report requests they could not do
 * (not understood, or undone right after) to `api.logAssist`, fire and forget.
 */
import type { ChatMessage } from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { api } from '@/api/index.ts'
import {
  chatStore,
  resetChatForTests,
  sendChat,
  undoTurn,
  type ChatDeps,
} from '@/editor/chat/chat.ts'
import { learnUndone, UNDO_WINDOW_MS } from '@/editor/chat/learn.ts'
import type { MusicPort } from '@/editor/panels/ai/autoedit/ports.ts'
import type { JobDeps, JobInput } from '@/editor/panels/ai/jobs.ts'
import { startAsk } from '@/editor/panels/ai/protools.ts'
import { createAiTasks } from '@/editor/panels/ai/tasks.ts'
import type { EditorStoreApi } from '@/state/editorStore.ts'
import { makeJob, richStore } from './panels/helpers.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(title: string) => number>(), {
    error: vi.fn<(title: string, description?: string) => number>(),
    success: vi.fn<(title: string) => number>(),
  }),
}))

const noMusic: MusicPort = {
  suggest: async () => [],
  import: async () => {
    throw new Error('unused')
  },
}

/** A host whose assistant job answers `result`. */
const modelJobs = (result: unknown): JobDeps => ({
  api: {
    createJob: async (input: JobInput) =>
      makeJob({ id: 'j1', kind: input.kind, status: 'done', progress: 1, result }),
    job: async (id: string) => makeJob({ id, status: 'running' }),
    cancelJob: async () => undefined,
  },
  events: { on: () => () => undefined },
  pollMs: 60_000,
})

let store: EditorStoreApi
let deps: ChatDeps
let logAssist: MockInstance<(typeof api)['logAssist']>
const last = () => chatStore.getState().messages.at(-1)!
const logged = () => logAssist.mock.calls.map(([e]) => e)

beforeEach(() => {
  resetChatForTests()
  store = richStore()
  deps = {
    store,
    jobs: { api: {} as never, events: {} as never },
    host: { load: async () => [], append: async () => undefined, patch: async () => undefined },
    music: noMusic,
  }
  logAssist = vi.spyOn(api, 'logAssist').mockResolvedValue({} as never)
})
afterEach(() => {
  resetChatForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('chat learning log', () => {
  it('logs a request nothing understood (keywords only, no model)', async () => {
    await sendChat('what do you reckon', { llm: false }, deps)
    expect(last().error).toBe(true)
    expect(logged()).toEqual([
      {
        surface: 'chat',
        request: 'what do you reckon',
        intents: [],
        outcome: 'not_understood',
        ranker: 'keywords',
      },
    ])
  })

  it('records that the model read it when the model found nothing', async () => {
    await sendChat(
      'make the sky purple',
      { llm: true },
      { ...deps, jobs: modelJobs({ intents: [], ranker: 'llm' }) },
    )
    expect(logged()).toEqual([
      expect.objectContaining({ outcome: 'not_understood', ranker: 'llm' }),
    ])
  })

  it('does not log turns that worked', async () => {
    await sendChat('brighter', { llm: false }, deps)
    await sendChat('more cinematic', { llm: false }, deps)
    expect(last().error).toBeFalsy()
    expect(logAssist).not.toHaveBeenCalled()
  })

  it('logs a turn undone with the Undo button right after it ran', async () => {
    await sendChat('brighter', { llm: false }, deps)
    undoTurn(last().id, deps)
    expect(last().undone).toBe(true)
    expect(logged()).toEqual([
      {
        surface: 'chat',
        request: 'brighter',
        intents: ['brighter'],
        outcome: 'undone',
        ranker: 'keywords',
      },
    ])
  })

  it('logs a turn reverted by "undo that" in the next turn, with the reader that ran it', async () => {
    await sendChat(
      'make it brighter except the first clip',
      { llm: true },
      { ...deps, jobs: modelJobs({ intents: [{ kind: 'brightness', amount: 1 }], ranker: 'llm' }) },
    )
    expect(last().error).toBeFalsy()
    await sendChat('undo that', { llm: false }, deps)
    expect(last().reverts).toHaveLength(1)
    expect(logged()).toEqual([
      {
        surface: 'chat',
        request: 'make it brighter except the first clip',
        intents: ['brighter'],
        outcome: 'undone',
        ranker: 'llm',
      },
    ])
  })

  it('an old turn undone later (after other requests, past the window) is not a miss', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
    await sendChat('brighter', { llm: false }, deps)
    const first = last()
    await sendChat('more cinematic', { llm: false }, deps)
    vi.setSystemTime(new Date(Date.now() + UNDO_WINDOW_MS + 1_000))
    undoTurn(first.id, deps)
    expect(chatStore.getState().messages.find((m) => m.id === first.id)?.undone).toBe(true)
    // "start over" reverts the rest: only turns not followed by another request count.
    await sendChat('start over', { llm: false }, deps)
    expect(logged()).toEqual([
      expect.objectContaining({ request: 'more cinematic', outcome: 'undone' }),
    ])
  })

  it('a turn undone within the window counts even after another request', () => {
    const now = Date.parse('2026-12-01T10:00:30Z')
    const msg = (id: string, role: ChatMessage['role'], text: string, at: string) =>
      ({ id, role, text, createdAt: at }) as ChatMessage
    const turn = {
      ...msg('a1', 'assistant', 'Done', '2026-12-01T10:00:00Z'),
      intents: [{ kind: 'look', look: 'cinematic', amount: 1 }],
    } as ChatMessage
    const messages = [
      msg('u1', 'user', 'film look', '2026-12-01T10:00:00Z'),
      turn,
      msg('u2', 'user', 'brighter', '2026-12-01T10:00:10Z'),
      msg('a2', 'assistant', 'Done', '2026-12-01T10:00:10Z'),
    ]
    learnUndone([turn], messages, 0, now)
    expect(logged()).toEqual([
      expect.objectContaining({ request: 'film look', intents: ['cinematic'], outcome: 'undone' }),
    ])
    learnUndone([turn], messages, 0, now + UNDO_WINDOW_MS)
    expect(logged()).toHaveLength(1)
  })

  it('never breaks the chat when the host cannot log (offline, older host)', async () => {
    logAssist.mockRejectedValue(new Error('offline'))
    await sendChat('what do you reckon', { llm: false }, deps)
    expect(last().error).toBe(true)
    logAssist.mockImplementation(() => {
      throw new Error('boom')
    })
    await sendChat('brighter', { llm: false }, deps)
    undoTurn(last().id, deps)
    expect(last().undone).toBe(true)
    expect(logAssist).toHaveBeenCalledTimes(2)
  })
})

describe('Ask bar learning log', () => {
  it('logs a request the Ask bar did not understand', async () => {
    const tasks = createAiTasks({ store, jobs: modelJobs({ actions: [], ranker: 'llm' }) })
    startAsk({ request: 'make the sky purple', llm: true }, tasks)
    await vi.waitFor(() => expect(tasks.store.getState().tasks.assist?.status).toBe('error'))
    expect(logged()).toEqual([
      {
        surface: 'ask',
        request: 'make the sky purple',
        intents: [],
        outcome: 'not_understood',
        ranker: 'llm',
      },
    ])
  })

  it('does not log a plan that worked', async () => {
    const tasks = createAiTasks({ store, jobs: modelJobs({}) })
    startAsk({ request: 'add captions', llm: false }, tasks)
    await vi.waitFor(() => expect(tasks.store.getState().tasks.assist?.status).not.toBe('running'))
    expect(logAssist).not.toHaveBeenCalled()
  })
})
