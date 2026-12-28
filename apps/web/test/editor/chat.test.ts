/** Reel chat controller: intents → one undo step per turn, per-turn undo, follow-ups, music. */
import {
  MusicSuggestRequest,
  duplicateClip,
  reelLength,
  sec,
  validateProject,
  type ChatMessage,
  type MediaClip,
  type Project,
} from '@reelforge/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/index.ts'
import {
  activeTurns,
  chatStore,
  clipForMoment,
  loadChat,
  resetChatForTests,
  resumeChat,
  sendChat,
  undoTurn,
  type ChatDeps,
  type ChatHost,
} from '@/editor/chat/chat.ts'
import { keepAsk, openAsk } from '@/editor/chat/ask.ts'
import type { MusicPort, MusicTrack } from '@/editor/panels/ai/autoedit/ports.ts'
import { idbClear, idbGet } from '@/lib/idb.ts'
import type { EditorStoreApi } from '@/state/editorStore.ts'
import type { JobInput } from '@/editor/panels/ai/jobs.ts'
import { makeAsset } from '../fixtures.ts'
import { makeJob, richStore } from './panels/helpers.ts'

const memoryHost = () => {
  const saved: ChatMessage[] = []
  const host: ChatHost = {
    load: async () => [...saved],
    append: async (_p, messages) => void saved.push(...messages),
    patch: async (_p, id, patch) => {
      const m = saved.find((x) => x.id === id)
      if (m) Object.assign(m, patch)
    },
  }
  return { host, saved }
}

const suggestNoMusic = vi.fn<MusicPort['suggest']>(async () => [])
const noMusic: MusicPort = {
  suggest: suggestNoMusic,
  import: async () => {
    throw new Error('unused')
  },
}

let store: EditorStoreApi
let deps: ChatDeps
let saved: ChatMessage[]
beforeEach(() => {
  resetChatForTests()
  localStorage.clear()
  store = richStore()
  const m = memoryHost()
  saved = m.saved
  deps = { store, jobs: { api: {} as never, events: {} as never }, host: m.host, music: noMusic }
})
afterEach(() => resetChatForTests())

const main = (p: Project | null): MediaClip[] =>
  p!.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]
const last = () => chatStore.getState().messages.at(-1)!

describe('reel chat', () => {
  it('shows the completed reply only after the host saves the whole turn', async () => {
    const save = Promise.withResolvers<void>()
    const append = vi.fn<ChatHost['append']>().mockReturnValue(save.promise)
    const pending = sendChat(
      'what do you reckon',
      { llm: false },
      {
        ...deps,
        host: { ...deps.host, append },
      },
    )

    await vi.waitFor(() => expect(append).toHaveBeenCalledOnce())
    expect(append.mock.calls[0]![1].map((entry) => entry.role)).toEqual(['user', 'assistant'])
    expect(chatStore.getState().messages.map((entry) => entry.role)).toEqual(['user'])
    expect(chatStore.getState().busy?.saving).toBe(true)

    save.resolve()
    await pending
    expect(chatStore.getState().messages.map((entry) => entry.role)).toEqual(['user', 'assistant'])
    expect(chatStore.getState().busy).toBeNull()
  })

  it('keeps what was said while the host was away and stores it afterwards', async () => {
    let away = true
    const stored: ChatMessage[][] = []
    const host: ChatHost = {
      ...deps.host,
      append: async (_p, m) => {
        if (away) throw new ApiError(0, 'offline')
        stored.push(m)
      },
    }
    await sendChat('make it brighter', { llm: false }, { ...deps, host })
    const said = chatStore.getState().messages
    undoTurn(said[1]!.id, { ...deps, host })
    away = false
    await sendChat('make it 1:1', { llm: false }, { ...deps, host })
    expect(stored).toHaveLength(1)
    expect(stored[0]!.map((m) => m.id)).toEqual(chatStore.getState().messages.map((m) => m.id))
    expect(stored[0]![1]).toMatchObject({ id: said[1]!.id, undone: true })
  })

  /** The app closed and opened again: only what is stored on the device is left. */
  const reopen = async (d: ChatDeps) => {
    const id = store.getState().project!.id
    resetChatForTests()
    await loadChat(id, d)
  }

  it('keeps what was said offline when the app is closed, and stores it once back', async () => {
    let away = true
    const offline = () => {
      if (away) throw new ApiError(0, 'offline')
    }
    const host: ChatHost = {
      load: async (p) => (offline(), deps.host.load(p)),
      append: async (p, m) => (offline(), deps.host.append(p, m)),
      patch: async (p, id, x) => (offline(), deps.host.patch(p, id, x)),
    }
    await sendChat('make it brighter', { llm: false }, { ...deps, host })
    await sendChat('make it 1:1', { llm: false }, { ...deps, host })
    const said = chatStore.getState().messages
    undoTurn(said[3]!.id, { ...deps, host })
    await vi.waitFor(async () =>
      expect(
        (await idbGet<ChatMessage[]>('drafts', `chat:${store.getState().project!.id}`))?.[3]
          ?.undone,
      ).toBe(true),
    )

    // Unpairing the phone clears what it kept of the host, not what the host never got.
    await idbClear('cache')
    // Still away: the conversation is there to read.
    await reopen({ ...deps, host })
    expect(chatStore.getState().messages.map((m) => m.id)).toEqual(said.map((m) => m.id))

    away = false
    await reopen({ ...deps, host })
    expect(chatStore.getState().messages.map((m) => m.id)).toEqual(said.map((m) => m.id))
    expect(saved.map((m) => [m.id, !!m.undone])).toEqual(said.map((m, i) => [m.id, i === 3]))

    // Nothing is left to send a second time.
    await reopen({ ...deps, host })
    expect(saved).toHaveLength(4)
  })

  it.each([true, false])(
    'keeps a message sent while the history loads (it loads: %s)',
    async (ok) => {
      const history = Promise.withResolvers<ChatMessage[]>()
      const host: ChatHost = { ...deps.host, load: () => history.promise }
      const loading = loadChat(store.getState().project!.id, { ...deps, host })
      await sendChat('make it brighter', { llm: false }, { ...deps, host })
      if (ok) history.resolve([])
      else history.reject(new ApiError(0, 'offline'))
      await loading
      expect(chatStore.getState().messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    },
  )

  it('keeps the request when the app is closed before the reply', async () => {
    const never: ChatHost = { ...deps.host, append: () => new Promise(() => undefined) }
    void sendChat('make it brighter', { llm: false }, { ...deps, host: never })
    await vi.waitFor(() => expect(chatStore.getState().busy?.saving).toBe(true))
    await vi.waitFor(async () =>
      expect(await idbGet('drafts', `chat:${store.getState().project!.id}`)).toHaveLength(2),
    )
    await reopen(deps)
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant'])
  })

  it('"make it more cinematic" applies a look as ONE undo step and lists the changes', async () => {
    const before = store.getState().project
    await sendChat('make it more cinematic', { llm: false }, deps)
    const p = store.getState().project!
    expect(p).not.toBe(before)
    expect(p.settings.letterbox).toBeDefined()
    expect(main(p)[0]!.adjustments.contrast).toBe(10)
    expect(main(p)[1]!.transitionIn?.type).toBe('dissolve')
    expect(store.getState().history.undoLabel).toBe('Chat: make it more cinematic')
    const reply = last()
    expect(reply.role).toBe('assistant')
    expect(reply.changes!.some((c) => /cinematic bars/i.test(c))).toBe(true)
    expect(reply.undo!.length).toBeGreaterThan(0)
    // The user's own song is never swapped by a look.
    expect(suggestNoMusic).not.toHaveBeenCalled()
    // Both messages are stored on the host.
    await vi.waitFor(() => expect(saved.map((m) => m.role)).toEqual(['user', 'assistant']))
  })

  it('applies the look when optional soundtrack discovery times out', async () => {
    store.getState().dispatch('Remove soundtrack', (d) => {
      d.tracks = d.tracks.filter((t) => t.kind !== 'audio')
    })
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const suggest = vi.fn<MusicPort['suggest']>(async (_request, signal) => {
      if (!signal) throw new Error('Expected a cancellation signal')
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    try {
      const pending = sendChat(
        'make it more cinematic',
        { llm: false },
        {
          ...deps,
          music: { ...noMusic, suggest },
        },
      )
      await vi.waitFor(() => expect(suggest).toHaveBeenCalledOnce())
      deadline.abort(new DOMException('Soundtrack lookup timed out', 'TimeoutError'))
      await pending
      expect(main(store.getState().project)[0]!.adjustments.contrast).toBe(10)
      expect(last().text).toContain('No song was added')
      expect(last().undo?.length).toBeGreaterThan(0)
    } finally {
      timeout.mockRestore()
    }
  })

  it('Undo on a turn reverts exactly that turn, even after later edits', async () => {
    const original = store.getState().project!
    await sendChat('brighter', { llm: false }, deps)
    const turn = last()
    // An unrelated edit after the chat turn.
    store.getState().dispatch('Rename', (d) => {
      d.name = 'Renamed'
    })
    undoTurn(turn.id, deps)
    const p = store.getState().project!
    expect(main(p)[0]!.adjustments.brightness).toBe(main(original)[0]!.adjustments.brightness)
    expect(p.name).toBe('Renamed')
    expect(last().undone).toBe(true)
    expect(activeTurns(chatStore.getState().messages)).toHaveLength(0)
    await vi.waitFor(() => expect(saved.find((m) => m.id === turn.id)?.undone).toBe(true))
  })

  it('will not overwrite a manual adjustment made after a chat turn', async () => {
    await sendChat('brighter', { llm: false }, deps)
    const turn = last()
    store.getState().dispatch('Adjust', (d) => {
      main(d)[0]!.adjustments.brightness = -5
    })
    const before = store.getState().project
    undoTurn(turn.id, deps)
    expect(store.getState().project).toBe(before)
    expect(last().undone).toBeUndefined()
  })

  it('will not apply inverse edits to clips that moved to different positions', async () => {
    await sendChat('brighter', { llm: false }, deps)
    const turn = last()
    store.getState().dispatch('Move', (d) => {
      main(d).reverse()
    })
    const before = store.getState().project
    undoTurn(turn.id, deps)
    expect(store.getState().project).toBe(before)
    expect(last().undone).toBeUndefined()
  })

  it('"more" / "less" follow the previous turn; "undo that" and "start over" revert', async () => {
    await sendChat('more cinematic', { llm: false }, deps)
    await sendChat('more', { llm: false }, deps)
    expect(main(store.getState().project)[0]!.adjustments.contrast).toBe(20)
    await sendChat('less', { llm: false }, deps)
    expect(main(store.getState().project)[0]!.adjustments.contrast).toBe(10)
    await sendChat('undo that', { llm: false }, deps)
    expect(main(store.getState().project)[0]!.adjustments.contrast).toBe(20)
    expect(last().reverts).toHaveLength(1)
    await sendChat('start over', { llm: false }, deps)
    const p = store.getState().project!
    expect(main(p)[0]!.adjustments.contrast).toBe(0)
    expect(p.settings.letterbox).toBeUndefined()
  })

  it('"I don’t like it" right after a change takes that change back, nothing else', async () => {
    await sendChat('brighter', { llm: false }, deps)
    const was = main(store.getState().project)[0]!.adjustments.brightness
    await sendChat('brighter', { llm: false }, deps)
    await sendChat('I don’t like it', { llm: false }, deps)
    expect(main(store.getState().project)[0]!.adjustments.brightness).toBe(was)
    expect(last().reverts).toHaveLength(1)
  })

  it('clip asks: remove the 2nd clip; bigger captions without captions resizes the title, without any text explains', async () => {
    await sendChat('remove the 2nd clip', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => c.id)).toEqual(['v1'])
    // The reel's only text is a title: "captions" means it.
    await sendChat('make captions bigger', { llm: false }, deps)
    expect(last().changes).toEqual(['Text “Hello” bigger (72 → 86 px)'])
    store.getState().dispatch('No text', (d) => {
      d.tracks = d.tracks.filter((t) => t.kind !== 'text')
    })
    await sendChat('make captions bigger', { llm: false }, deps)
    expect(last()).toMatchObject({ error: true })
    expect(last().text).toMatch(/no text or captions/i)
  })

  it('one clip: trim, slow motion, mute and move, each as one undo step', async () => {
    await sendChat('trim the 2nd clip to 1 second', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => c.duration)).toEqual([sec(2), sec(1)])
    expect(store.getState().history.undoLabel).toBe('Chat: trim the 2nd clip to 1 second')
    expect(last().changes).toEqual(['Clip 2: 3 s → 1 s', 'Length 5 s → 3 s'])

    await sendChat('slow motion on the first clip', { llm: false }, deps)
    let clips = main(store.getState().project)
    expect(clips[0]).toMatchObject({ id: 'v1', speed: 0.5, duration: sec(4) })
    expect(last().text).toMatch(/slow motion on clip 1/i)

    await sendChat('mute the last clip', { llm: false }, deps)
    expect(main(store.getState().project)[1]!.audio.muted).toBe(true)
    expect(main(store.getState().project)[0]!.audio.muted).toBe(false)

    await sendChat('move the last clip to the start', { llm: false }, deps)
    clips = main(store.getState().project)
    expect(clips.map((c) => c.id)).toEqual(['v2', 'v1'])
    expect(last().undo!.length).toBeGreaterThan(0)

    // Each turn undoes on its own.
    await sendChat('undo that', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => c.id)).toEqual(['v1', 'v2'])
    expect(main(store.getState().project)[1]!.audio.muted).toBe(true)
  })

  it('clip numbers are read against the reel before the turn changes it', async () => {
    store.getState().dispatch('Third clip', (d) => {
      duplicateClip(d, 'v2').id = 'v3'
    })
    await sendChat('remove the first clip and mute clip 2', { llm: false }, deps)
    const clips = main(store.getState().project)
    expect(clips.map((c) => c.id)).toEqual(['v2', 'v3'])
    expect(clips.map((c) => c.audio.muted)).toEqual([true, false])
    expect(last().error).toBeFalsy()
  })

  it('"more" after a turn that renumbered the clips acts on the same clip', async () => {
    store.getState().dispatch('Third clip', (d) => {
      duplicateClip(d, 'v2').id = 'v3'
    })
    await sendChat('remove the first clip and slow mo clip 2', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => [c.id, c.speed])).toEqual([
      ['v2', 0.5],
      ['v3', 1],
    ])
    // Clip 2 of that request is clip 1 now.
    await sendChat('more', { llm: false }, deps)
    expect(last().error).toBeFalsy()
    expect(main(store.getState().project).map((c) => [c.id, c.speed])).toEqual([
      ['v2', 0.33],
      ['v3', 1],
    ])
    expect(store.getState().history.undoLabel).toBe('Chat: more')

    await sendChat('move clip 2 to the start and slow mo clip 2', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => [c.id, c.speed])).toEqual([
      ['v3', 0.5],
      ['v2', 0.33],
    ])
    await sendChat('less', { llm: false }, deps)
    expect(main(store.getState().project).map((c) => [c.id, c.speed])).toEqual([
      ['v3', 0.75],
      ['v2', 0.33],
    ])
  })

  it('"slower" / "speed up" change the clip speed as it is, one undo step each', async () => {
    const speeds = () => main(store.getState().project).map((c) => c.speed)
    await sendChat('slow mo the 1st clip', { llm: false }, deps)
    expect(speeds()).toEqual([0.5, 1])
    // Already slow: slower still (an absolute 0.75x would have sped it up).
    await sendChat('slow clip 1 down even more', { llm: false }, deps)
    expect(speeds()).toEqual([0.33, 1])
    expect(store.getState().history.undoLabel).toBe('Chat: slow clip 1 down even more')
    expect(last().intents).toEqual([{ kind: 'clipSpeed', index: 1, factor: 0.667, relative: true }])
    // "More" continues the same way (down to the slowest speed); "less" backs off a little.
    await sendChat('more', { llm: false }, deps)
    expect(speeds()).toEqual([0.25, 1])
    await sendChat('less', { llm: false }, deps)
    expect(speeds()[0]).toBeGreaterThan(0.25)
    expect(speeds()[0]).toBeLessThan(0.33)

    await sendChat('play clip 2 at 2x', { llm: false }, deps)
    await sendChat('speed up clip 2', { llm: false }, deps)
    expect(speeds()[1]).toBe(3)
    await sendChat('undo that', { llm: false }, deps)
    expect(speeds()[1]).toBe(2)
    await sendChat('clip 2 back to normal speed', { llm: false }, deps)
    expect(speeds()[1]).toBe(1)
  })

  it('a clip number the reel does not have gets a friendly answer and changes nothing', async () => {
    const before = store.getState().project
    await sendChat('slow mo the 5th clip', { llm: false }, deps)
    expect(store.getState().project).toBe(before)
    expect(last()).toMatchObject({ error: true, text: 'There is no clip 5 (the reel has 2 clips)' })
  })

  it('an already muted clip: nothing changes, and the reply says why', async () => {
    await sendChat('mute clip 1', { llm: false }, deps)
    await sendChat('mute clip 1', { llm: false }, deps)
    expect(last().text).toBe('Nothing needed changing. Clip 1 is already muted.')
  })

  it('"change the music" imports a royalty-free, trend-matched track', async () => {
    const song = makeAsset({ id: 'lib', kind: 'audio', duration: sec(60), hasVideo: false })
    const suggest = vi.fn<MusicPort['suggest']>(async () => [
      { id: 'jamendo:1', title: 'Night Drive' },
    ])
    const music: MusicPort = { suggest, import: async () => ({ asset: song }) }
    await sendChat('change the music', { llm: false }, { ...deps, music })
    expect(suggest).toHaveBeenCalledWith(
      expect.objectContaining({ order: 'trend' }),
      expect.anything(),
    )
    const audio = store.getState().project!.tracks.find((t) => t.kind === 'audio')!.clips
    expect(audio.map((c) => ('assetId' in c ? c.assetId : ''))).toEqual(['lib'])
    expect(last().changes!.join(' ')).toMatch(/Night Drive/)
  })

  describe('a certain kind of song', () => {
    const song = makeAsset({ id: 'lib', kind: 'audio', duration: sec(60), hasVideo: false })
    const ask = async (text: string, track: Partial<MusicTrack> = {}, llm = true) => {
      const suggest = vi.fn<MusicPort['suggest']>(async () => [
        { id: 'jamendo:1', title: 'Night Drive', ...track },
      ])
      const load = vi.fn<MusicPort['import']>(async () => ({ asset: song }))
      await sendChat(text, { llm }, { ...deps, music: { suggest, import: load } })
      return { asked: suggest.mock.calls[0]?.[0], length: load.mock.calls[0]?.[2] }
    }

    // With the model too: it is not waited for (a call to it fails this test).
    it('"add a hindi song" looks for one at once, for the length of the reel', async () => {
      const { asked, length } = await ask('add a hindi song')
      expect(asked).toMatchObject({ vibe: 'hindi', asked: 'words' })
      expect(length).toBe(asked!.duration)
      expect(last().text).not.toMatch(/no free song|claim/)
    })

    it('says so when the song is not what was asked for', async () => {
      await ask('add a hindi song', { misses: ['hindi'], held: true })
      expect(last().text).toMatch(/free songs for “hindi” may get a copyright claim on Instagram/)
      await ask('a harp song', { misses: ['harp'] }, false)
      expect(last().text).toMatch(/found no free song for “harp”/)
      await ask('a song like Blinding Lights', { misses: ['blinding lights'] })
      expect(last().text).toMatch(/don’t know how “blinding lights” sounds/)
    })

    it('says that a chart song cannot be had, and still gives a free one', async () => {
      await ask('add the song calm down')
      expect(last().text).toMatch(/can’t add “calm down”: only free-to-use songs/)
      expect(last().changes!.join(' ')).toMatch(/Night Drive/)
      await ask('trending song please')
      expect(last().text).toMatch(/Songs from the charts can’t be saved in the reel/)
    })

    it('"something calmer" right after a new song is the next song', async () => {
      await ask('another song')
      expect((await ask('something calmer')).asked).toMatchObject({ mood: 'chill' })
    })
  })

  describe('a reel without a song', () => {
    const song = makeAsset({ id: 'lib', kind: 'audio', duration: sec(60), hasVideo: false })
    const music: MusicPort = {
      suggest: async () => [{ id: 'jamendo:1', title: 'Night Drive' }],
      import: async () => ({ asset: song }),
    }
    const songs = () =>
      store
        .getState()
        .project!.tracks.filter((t) => t.kind === 'audio')
        .flatMap((t) => t.clips.map((c) => ('assetId' in c ? c.assetId : '')))
    beforeEach(() =>
      store.getState().dispatch('Remove soundtrack', (d) => {
        d.tracks = d.tracks.filter((t) => t.kind !== 'audio')
      }),
    )

    // With the model as well: it answered "I can't, I have no access to your video".
    it.each(['Where is the music?', 'add music', 'can you add the music yourself', 'no music?'])(
      '"%s" gives it one',
      async (ask) => {
        await sendChat(ask, { llm: true }, { ...deps, music })
        expect(songs()).toEqual(['lib'])
        expect(last().undo?.length).toBeGreaterThan(0)
      },
    )

    it('"Add yourself pls" after an answer about the song does it', async () => {
      const at = new Date().toISOString()
      saved.push(
        { id: 'm1', role: 'user', text: 'hm', createdAt: at },
        {
          id: 'm2',
          role: 'assistant',
          text: 'There is no music on this reel yet. You can add a song.',
          createdAt: at,
        },
      )
      await loadChat(store.getState().project!.id, deps)
      await sendChat('Add yourself pls', { llm: true }, { ...deps, music })
      expect(songs()).toEqual(['lib'])
    })

    it('takes a song the host has when the library is out of reach', async () => {
      store.getState().upsertAsset(
        makeAsset({
          id: 'old',
          kind: 'audio',
          hasVideo: false,
          duration: sec(60),
          beats: Array.from({ length: 100 }, (_, i) => i * 500_000),
          music: {
            trackId: 't:old',
            source: 'test',
            title: 'Old one',
            artist: '',
            licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
          },
        }),
      )
      const away: MusicPort = { ...music, suggest: () => Promise.reject(new Error('offline')) }
      await sendChat('add music', { llm: false }, { ...deps, music: away })
      expect(songs()).toEqual(['old'])
    })

    it('says plainly that there is none when nothing can be found', async () => {
      await sendChat('add music', { llm: false }, deps)
      expect(songs()).toEqual([])
      expect(last().text).toMatch(/no free song could be found/i)
      expect(last().text).not.toMatch(/music stays/)
    })
  })

  describe('left in the middle of a request', () => {
    const id = () => store.getState().project!.id
    const reopened = async () => {
      resetChatForTests()
      await loadChat(id(), deps)
    }

    it('is answered when the reel is opened again, once', async () => {
      const text = 'make it brighter'
      const user = { id: 'u1', role: 'user' as const, text, createdAt: new Date().toISOString() }
      saved.push(user)
      keepAsk(id(), 'u1', text)
      await reopened()
      await resumeChat(id(), { llm: false }, deps)
      expect(main(store.getState().project)[0]!.adjustments.exposure).toBeGreaterThan(0)
      expect(chatStore.getState().messages.map((m) => m.role)).toEqual(['user', 'assistant'])
      const now = store.getState().project
      await reopened()
      await resumeChat(id(), { llm: false }, deps)
      expect(store.getState().project).toBe(now)
    })

    it('is not done twice when the edit was on the reel already', async () => {
      const append = vi.fn<ChatHost['append']>(() => new Promise(() => undefined))
      void sendChat('make it brighter', { llm: false }, { ...deps, host: { ...deps.host, append } })
      await vi.waitFor(() => expect(store.getState().history.undoLabel).toMatch(/^Chat: /))
      expect(openAsk(id())).toBeUndefined()
    })

    it('gives up after the second try, and forgets what is long ago', () => {
      keepAsk('p', 'u1', 'x')
      expect(openAsk('p')).toMatchObject({ id: 'u1', tries: 1 })
      keepAsk('p', 'u1', 'x')
      expect(openAsk('p')).toBeUndefined()
      keepAsk('q', 'u2', 'x')
      vi.setSystemTime(Date.now() + 31 * 60_000)
      expect(openAsk('q')).toBeUndefined()
      vi.useRealTimers()
    })
  })

  it('a reel that has had sixty songs still gets another one', async () => {
    for (let i = 0; i < 60; i++)
      store.getState().upsertAsset(
        makeAsset({
          id: `song${i}`,
          kind: 'audio',
          hasVideo: false,
          createdAt: new Date(1e12 + i * 1000).toISOString(),
          music: {
            trackId: `t:${i}`,
            source: 'test',
            title: `Song ${i}`,
            artist: '',
            licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
          },
        }),
      )
    const asked: string[][] = []
    const song = makeAsset({ id: 'lib', kind: 'audio', duration: sec(60), hasVideo: false })
    const suggest = vi.fn<MusicPort['suggest']>(async (req) => {
      const { exclude } = MusicSuggestRequest.parse(req)
      asked.push(exclude)
      return [...Array(60).keys()]
        .map((i) => ({ id: `t:${i}`, title: `Song ${i}` }))
        .filter((t) => !exclude.includes(t.id))
    })
    // The first one does not download.
    const music: MusicPort = {
      suggest,
      import: async (t) => {
        if (t.id === 't:0') throw new Error('gone')
        return { asset: song }
      },
    }
    await sendChat('change the music', { llm: false }, { ...deps, music })
    expect(asked.map((x) => x.length)).toEqual([60, 8])
    expect(asked[1]).toContain('t:59')
    expect(last().changes!.join(' ')).toMatch(/Song 1/)
  })

  it('unknown requests without the model get a helpful answer and change nothing', async () => {
    const before = store.getState().project
    await sendChat('what do you reckon', { llm: false }, deps)
    expect(store.getState().project).toBe(before)
    expect(last()).toMatchObject({ error: true })
  })

  describe('routing between the keywords and the model', () => {
    /** Host whose director answers with `steps`; records the requests it saw. */
    const modelHost = (steps: unknown[], say: { reply?: string; cannot?: string } = {}) => {
      const asked: string[] = []
      const jobs: ChatDeps['jobs'] = {
        api: {
          createJob: async (input: JobInput) => {
            if (input.kind === 'transcribe')
              return makeJob({
                id: 'j2',
                kind: input.kind,
                status: 'done',
                progress: 1,
                result: { language: 'en', words: [] },
              })
            if (input.kind === 'assistant')
              asked.push(String((input.payload as { request?: unknown }).request))
            return makeJob({
              id: 'j1',
              kind: input.kind,
              status: 'done',
              progress: 1,
              result: { think: '', steps, reply: '', cannot: '', ...say, ranker: 'llm' },
            })
          },
          job: async (id: string) => makeJob({ id, status: 'running' }),
          cancelJob: async () => undefined,
        },
        events: { on: () => () => undefined },
        pollMs: 60_000,
      } as never
      return { asked, jobs }
    }

    it('plain asks never wait for the model', async () => {
      const m = modelHost([{ do: 'adjust', text: 'exposure', value: -20 }])
      await sendChat('brighter', { llm: true }, { ...deps, jobs: m.jobs })
      expect(m.asked).toEqual([])
      expect(last().changes!.join(' ')).toMatch(/bright/i)
    })

    it('a negation sends the request to the model, whose reading wins', async () => {
      const m = modelHost([{ do: 'adjust', text: 'exposure', value: 20 }])
      await sendChat("brighter but don't add captions", { llm: true }, { ...deps, jobs: m.jobs })
      expect(m.asked).toEqual(["brighter but don't add captions"])
      expect(suggestNoMusic).not.toHaveBeenCalled()
      expect(last().error).toBeFalsy()
    })

    it('an empty answer runs what the keywords read for certain, never a doubtful reading', async () => {
      const m = modelHost([])
      await sendChat('slow mo the 2nd clip', { llm: true }, { ...deps, jobs: m.jobs })
      expect(m.asked).toHaveLength(1)
      expect(main(store.getState().project)[1]!.speed).toBe(0.5)
      const before = store.getState().project
      await sendChat("brighter but don't add captions", { llm: true }, { ...deps, jobs: m.jobs })
      expect(last().error).toBe(true)
      expect(store.getState().project).toBe(before)
    })

    it('free phrasing gets clip steps from the model', async () => {
      const m = modelHost([{ do: 'clip_volume', clips: [1], value: 0 }])
      await sendChat(
        'the opening shot has awful sound, turn it off',
        { llm: true },
        { ...deps, jobs: m.jobs },
      )
      expect(m.asked).toHaveLength(1)
      expect(main(store.getState().project)[0]!.audio.muted).toBe(true)
      expect(last().changes).toEqual(['Muted clip 1'])
    })

    it('never says that it cannot get at the reel, and offers something that works', async () => {
      const m = modelHost([], {
        cannot:
          "I can't add yourself to the reel because I don't have access to your video footage.",
      })
      await sendChat('put a bow on it', { llm: true }, { ...deps, jobs: m.jobs })
      expect(last().text).not.toMatch(/access/)
      expect(last().chips?.length).toBeGreaterThan(0)
    })

    it('passes on what it cannot do, and changes nothing', async () => {
      const m = modelHost([], { cannot: 'Posting to Instagram is done from Export.' })
      const before = store.getState().project
      await sendChat('post it to my insta for me', { llm: true }, { ...deps, jobs: m.jobs })
      expect(store.getState().project).toBe(before)
      expect(last().text).toBe('Posting to Instagram is done from Export.')
    })

    it('does every part of a long request in one undo step', async () => {
      const m = modelHost([
        { do: 'remove', clips: [1] },
        { do: 'length', value: 2, text: 'exact' },
        { do: 'add_text', text: 'the end', place: 'end' },
        { do: 'adjust', text: 'warmth', value: 20 },
      ])
      const before = store.getState().project!
      await sendChat(
        'drop the first one, two seconds total, say the end, warmer',
        { llm: true },
        { ...deps, jobs: m.jobs },
      )
      const p = store.getState().project!
      expect(main(p).map((c) => c.id)).toEqual(['v2'])
      expect(reelLength(p)).toBe(sec(2))
      expect(validateProject(p, store.getState().assets)).toEqual([])
      undoTurn(last().id, { ...deps, jobs: m.jobs })
      expect(store.getState().project!.tracks).toEqual(before.tracks)
    })

    it('understands several plain wishes without the model', async () => {
      const m = modelHost([])
      const o = { ...deps, jobs: m.jobs }
      await sendChat('mkae it 2 secs n black n white pls', { llm: true }, o)
      expect(m.asked).toEqual([])
      const p = store.getState().project!
      expect(reelLength(p)).toBe(sec(2))
      expect(main(p).every((c) => c.adjustments.saturation === -100)).toBe(true)
    })

    it('takes back one side of the edit only', async () => {
      const m = modelHost([])
      const o = { ...deps, jobs: m.jobs }
      await sendChat('write "miss u" at the end and make it warmer', { llm: true }, o)
      const said = () =>
        store
          .getState()
          .project!.tracks.flatMap((t) =>
            t.clips.flatMap((c) => (c.type === 'text' ? [c.text] : [])),
          )
      expect(said()).toContain('miss u')
      await sendChat('undo just the text', { llm: true }, o)
      expect(m.asked).toEqual([])
      expect(said()).not.toContain('miss u')
      expect(main(store.getState().project)[0]!.adjustments.temperature).toBeGreaterThan(0)
      expect(last().text).toBe('The text is as before.')
    })

    it('says so when that side never changed', async () => {
      const m = modelHost([])
      const before = store.getState().project
      await sendChat('undo just the colours', { llm: true }, { ...deps, jobs: m.jobs })
      expect(last()).toMatchObject({ error: true })
      expect(last().text).toMatch(/has not changed/)
      expect(store.getState().project).toBe(before)
    })

    it('puts an undone change back when asked in other words', async () => {
      const m = modelHost([])
      const o = { ...deps, jobs: m.jobs }
      await sendChat('make it 2 seconds', { llm: true }, o)
      await sendChat('undo', { llm: true }, o)
      expect(reelLength(store.getState().project!)).not.toBe(sec(2))
      await sendChat('actually no put it back', { llm: true }, o)
      expect(m.asked).toEqual([])
      expect(reelLength(store.getState().project!)).toBe(sec(2))
    })

    it('does the same to the clip that was meant', async () => {
      const m = modelHost([])
      const o = { ...deps, jobs: m.jobs }
      const ids = main(store.getState().project).map((c) => c.id)
      await sendChat('remove the first clip', { llm: true }, o)
      await sendChat('no the other one, the second clip', { llm: true }, o)
      expect(m.asked).toEqual([])
      expect(main(store.getState().project).map((c) => c.id)).toEqual(ids.filter((_, i) => i !== 1))
    })

    it('never says a voice was added', async () => {
      const m = modelHost([{ do: 'add_text', text: 'welcome', clips: [1] }])
      const before = store.getState().project
      await sendChat('add a voiceover saying welcome', { llm: true }, { ...deps, jobs: m.jobs })
      expect(store.getState().project).toBe(before)
      expect(last().text).toMatch(/^I can’t make a voice speak/)
    })

    it('points at the AI tool when chat cannot do it', async () => {
      const m = modelHost([])
      await sendChat('reframe it to follow my face', { llm: true }, { ...deps, jobs: m.jobs })
      expect(last()).toMatchObject({ error: true })
      expect(last().text).toMatch(/Auto reframe/)
    })
  })

  it('loads the stored conversation of a project', async () => {
    await sendChat('brighter', { llm: false }, deps)
    await vi.waitFor(() => expect(saved).toHaveLength(2))
    resetChatForTests()
    await loadChat(store.getState().project!.id, deps)
    expect(chatStore.getState().messages.map((m) => m.text)).toEqual([
      'brighter',
      expect.stringMatching(/brighter/i),
    ])
  })

  it('maps a source moment to the clip that shows it', () => {
    const clips = main(store.getState().project)
    expect(clipForMoment(clips, { assetId: 'a2', start: sec(1), end: sec(2) })?.id).toBe('v2')
    expect(clipForMoment(clips, { assetId: 'zz', start: 0, end: 1 })).toBeUndefined()
  })
})
