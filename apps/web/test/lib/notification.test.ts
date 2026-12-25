import { afterEach, describe, expect, it, vi } from 'vitest'
import { onOpenFromNotification, openFromNotification, toNotification } from '@/lib/notification.ts'

const HERE = 'https://studio.example'

describe('what a push shows', () => {
  it('the title, the reel and where a tap leads', () => {
    expect(
      toNotification(
        JSON.stringify({
          web_push: 8030,
          notification: {
            title: 'Your reel is ready',
            body: 'Summer',
            tag: 'p1',
            navigate: `${HERE}/p/p1`,
          },
        }),
        HERE,
      ),
    ).toEqual({
      title: 'Your reel is ready',
      options: { body: 'Summer', tag: 'p1', icon: '/icons/icon-192.png', data: { path: '/p/p1' } },
    })
  })

  it.each([
    undefined,
    '',
    'null',
    'nonsense',
    '{"notification":{"title":3,"navigate":"https://elsewhere.example/x"}}',
  ])('something is shown for %j as well, and it leads nowhere else', (text) => {
    expect(toNotification(text, HERE)).toMatchObject({
      title: 'ReelForge',
      options: { data: { path: '/' } },
    })
  })
})

describe('a tap on it', () => {
  afterEach(() => vi.unstubAllGlobals())
  const win = (url: string, answers: boolean) => ({
    url: HERE + url,
    visibilityState: 'hidden' as const,
    focus: vi.fn<() => Promise<never>>().mockResolvedValue(undefined as never),
    navigate: vi.fn<(u: string) => Promise<null>>().mockResolvedValue(null),
    postMessage: vi.fn<(m: unknown, ports: MessagePort[]) => void>((_, [port]) => {
      if (answers) port!.postMessage(true)
    }),
  })
  const open = async (w?: ReturnType<typeof win>) => {
    const openWindow = vi.fn<(u: string) => Promise<null>>().mockResolvedValue(null)
    await openFromNotification(
      { matchAll: () => Promise.resolve(w ? [w as never] : []), openWindow },
      '/p/p1',
      30,
    )
    return openWindow
  }

  it('opens the app when it is closed', async () => {
    expect(await open()).toHaveBeenCalledWith('/p/p1')
  })

  it('goes there in the open app without loading it anew', async () => {
    const w = win('/', true)
    expect(await open(w)).not.toHaveBeenCalled()
    expect(w.focus).toHaveBeenCalled()
    expect(w.postMessage.mock.calls[0]![0]).toEqual({ type: 'OPEN', path: '/p/p1' })
    expect(w.navigate).not.toHaveBeenCalled()
  })

  it('an app that does not wake up is loaded there', async () => {
    const w = win('/', false)
    await open(w)
    expect(w.navigate).toHaveBeenCalledWith('/p/p1')
  })

  it('the reel that is open already only comes to the front', async () => {
    const w = win('/p/p1', true)
    await open(w)
    expect(w.focus).toHaveBeenCalled()
    expect(w.postMessage).not.toHaveBeenCalled()
  })

  it('the page answers and goes', () => {
    const sw = new EventTarget()
    vi.stubGlobal('navigator', { serviceWorker: sw })
    const go = vi.fn<(p: string) => void>()
    const stop = onOpenFromNotification(go)
    const port = { postMessage: vi.fn<(v: unknown) => void>() }
    const say = (data: unknown) =>
      sw.dispatchEvent(Object.assign(new Event('message'), { data, ports: [port] }))
    say({ type: 'OPEN', path: '/p/p1' })
    say({ type: 'other' })
    expect(go.mock.calls).toEqual([['/p/p1']])
    expect(port.postMessage).toHaveBeenCalledTimes(1)
    stop()
    say({ type: 'OPEN', path: '/p/p1' })
    expect(go).toHaveBeenCalledTimes(1)
  })
})
