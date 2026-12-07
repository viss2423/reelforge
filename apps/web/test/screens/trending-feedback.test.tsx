/**
 * Thumbs up/down on Trending Now: on the top topics and in the reel idea sheet, optimistic (a
 * thumbs-down hides the topic before the host answers), rolled back when the host refuses.
 */
import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auth } from '@/api/index.ts'
import { createQueryClient } from '@/api/queries.ts'
import { Toaster } from '@/components/Toast.tsx'
import { TrendingScreen } from '@/screens/TrendingScreen.tsx'

const NOW = '2026-12-07T10:00:00Z'
const topic = (text: string, niches: string[] = []) => ({
  text,
  weight: 0.8,
  sources: ['google-trends'],
  lifecycle: 'steady',
  velocity: 0,
  niches,
})
const idea = (t: string) => ({
  topic: t,
  title: `Idea for ${t}`,
  hooks: [`POV: ${t}`],
  shots: ['Wide', 'Close'],
  caption: 'Caption',
  hashtags: ['tag'],
  template: '',
})

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

type Vote = { topic: string; vote: 'up' | 'down'; at: string }

/** A fake host: GET /api/trends reflects the votes it accepted. */
const host = () => {
  const votes: Vote[] = []
  const posts: unknown[] = []
  const ok = async () =>
    Response.json({ votes, affinity: votes.some((v) => v.vote === 'up') ? { food: 0.46 } : {} })
  /** Held answers, in request order (see `hold`). */
  const held: Array<() => Promise<Response>> = []
  const answer = () => held.shift()?.() ?? ok()
  const summary = () => {
    const hidden = new Set(votes.filter((v) => v.vote === 'down').map((v) => v.topic))
    const up = new Set(votes.filter((v) => v.vote === 'up').map((v) => v.topic))
    const topics = [topic('snow day'), topic('christmas cookies', ['food']), topic('ugly jumpers')]
      .filter((x) => !hidden.has(x.text))
      .map((x) => (up.has(x.text) ? { ...x, vote: 'up' } : x))
    return {
      enabled: true,
      generatedAt: NOW,
      rerankedAt: NOW,
      lastError: null,
      stale: false,
      running: false,
      nextRunAt: null,
      sources: [{ id: 'google-trends', name: 'Google Trends', state: 'ok', items: 3 }],
      topics,
      hashtags: [],
      formats: [],
      aesthetics: [],
      sounds: [],
      items: [],
      ideas: [idea('snow day'), idea('christmas cookies')].filter((i) => !hidden.has(i.topic)),
      feedback: { votes, affinity: {} },
      llm: { used: false },
      settings: { autoPublish: false, niches: [] },
      publishAvailable: false,
      publish: null,
    }
  }
  const fetchMock = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = new URL(urlOf(input), 'https://host')
    const method = init.method ?? 'GET'
    if (method === 'GET' && url.pathname === '/api/trends') return Response.json(summary())
    if (method === 'GET' && url.pathname === '/api/packs')
      return Response.json({
        index: { version: '1', updatedAt: '2026-01-01', packs: [], fonts: [] },
        manifests: [],
      })
    if (method === 'POST' && url.pathname === '/api/trends/feedback') {
      const body = JSON.parse(typeof init.body === 'string' ? init.body : 'null') as {
        topic: string
        vote: Vote['vote'] | 'clear'
      }
      posts.push(body)
      const res = await answer()
      if (res.ok) {
        const i = votes.findIndex((v) => v.topic === body.topic)
        if (i >= 0) votes.splice(i, 1)
        if (body.vote !== 'clear') votes.push({ topic: body.topic, vote: body.vote, at: NOW })
      }
      return res
    }
    return Response.json({ message: `no route ${url.pathname}` }, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    posts,
    /** Paths of every request, as `METHOD /path`. */
    requests: () =>
      fetchMock.mock.calls.map(
        ([u, i]) => `${i?.method ?? 'GET'} ${new URL(urlOf(u), 'https://host').pathname}`,
      ),
    /**
     * The next feedback answer (or the one after an earlier held one) waits for `release`
     * (to see the optimistic state).
     */
    hold: () => {
      let release!: (r: Response) => void
      held.push(() => new Promise<Response>((r) => (release = r)))
      return (r: Response) => release(r)
    },
  }
}

const renderTrending = () => {
  const router = createMemoryRouter([{ path: '/trending', element: <TrendingScreen /> }], {
    initialEntries: ['/trending'],
  })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
}

const topRows = async () => screen.findByTestId('trend-topics')

beforeEach(() => {
  auth.setSession({ token: 'tok', deviceId: 'dev1' })
})

describe('Trending feedback', () => {
  it('thumbs-down hides a topic at once, lists it under Hidden topics; Show again', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    expect(within(list).getByText('Snow Day')).toBeTruthy()
    const release = h.hold()
    fireEvent.click(within(list).getByRole('button', { name: 'Not interested in Snow Day' }))
    // Optimistic: gone before the host answers.
    await waitFor(() => expect(within(list).queryByText('Snow Day')).toBeNull())
    expect(h.posts).toEqual([{ topic: 'snow day', vote: 'down' }])
    release(Response.json({ votes: [{ topic: 'snow day', vote: 'down', at: NOW }], affinity: {} }))
    const toggle = await screen.findByRole('button', { name: 'Show (1)' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    const again = await screen.findByRole('button', { name: 'Show Snow Day again' })
    fireEvent.click(again)
    await waitFor(() => expect(h.posts.at(-1)).toEqual({ topic: 'snow day', vote: 'clear' }))
    await waitFor(() => expect(within(list).getByText('Snow Day')).toBeTruthy())
  })

  it('rolls the vote back when the host refuses', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    const release = h.hold()
    fireEvent.click(within(list).getByRole('button', { name: 'Not interested in Ugly Jumpers' }))
    await waitFor(() => expect(within(list).queryByText('Ugly Jumpers')).toBeNull())
    release(Response.json({ message: 'trend engine is not running' }, { status: 503 }))
    await waitFor(() => expect(within(list).getByText('Ugly Jumpers')).toBeTruthy())
    expect(screen.queryByTestId('trend-hidden-topics')).toBeNull()
  })

  it('thumbs-up is a pressed toggle on the topic row and in the idea sheet', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    const like = within(list).getByRole('button', { name: 'More like Christmas Cookies' })
    expect(like.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(like)
    await waitFor(() => expect(like.getAttribute('aria-pressed')).toBe('true'))
    expect(h.posts).toEqual([{ topic: 'christmas cookies', vote: 'up' }])

    // The idea sheet shows the same vote; pressing thumbs-up again takes it back.
    fireEvent.click(within(list).getByRole('button', { name: 'Reel idea for christmas cookies' }))
    const sheet = await screen.findByTestId('reel-idea')
    const sheetLike = within(sheet).getByRole('button', { name: 'More like Christmas Cookies' })
    expect(sheetLike.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(sheetLike)
    await waitFor(() => expect(sheetLike.getAttribute('aria-pressed')).toBe('false'))
    expect(h.posts.at(-1)).toEqual({ topic: 'christmas cookies', vote: 'clear' })
  })

  it('thumbs-down in the idea sheet closes it and hides the topic', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    fireEvent.click(within(list).getByRole('button', { name: 'Reel idea for snow day' }))
    const sheet = await screen.findByTestId('reel-idea')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Not interested in Snow Day' }))
    await waitFor(() => expect(screen.queryByTestId('reel-idea')).toBeNull())
    await waitFor(() => expect(within(list).queryByText('Snow Day')).toBeNull())
    expect(h.posts).toEqual([{ topic: 'snow day', vote: 'down' }])
    // Closing first: the sheet does not ask the host for the (now hidden) topic's idea.
    expect(h.requests()).not.toContain('POST /api/trends/ideas')
  })

  it('a refused vote rolls back only its own topic, not a vote made meanwhile', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    const releaseDown = h.hold()
    const releaseUp = h.hold()
    fireEvent.click(within(list).getByRole('button', { name: 'Not interested in Snow Day' }))
    await waitFor(() => expect(within(list).queryByText('Snow Day')).toBeNull())
    const like = within(list).getByRole('button', { name: 'More like Christmas Cookies' })
    fireEvent.click(like)
    await waitFor(() => expect(like.getAttribute('aria-pressed')).toBe('true'))
    await waitFor(() => expect(h.posts).toHaveLength(2))

    releaseDown(Response.json({ message: 'trend engine is not running' }, { status: 503 }))
    await waitFor(() => expect(within(list).getByText('Snow Day')).toBeTruthy())
    // The thumbs-up still waiting for the host keeps its optimistic state.
    await new Promise((r) => setTimeout(r, 50))
    expect(
      within(list)
        .getByRole('button', { name: 'More like Christmas Cookies' })
        .getAttribute('aria-pressed'),
    ).toBe('true')

    releaseUp(
      Response.json({ votes: [{ topic: 'christmas cookies', vote: 'up', at: NOW }], affinity: {} }),
    )
    await waitFor(() =>
      expect(
        within(list)
          .getByRole('button', { name: 'More like Christmas Cookies' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    expect(within(list).getByText('Snow Day')).toBeTruthy()
  })

  it('Undo after thumbs-down restores the thumbs-up it replaced', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    fireEvent.click(within(list).getByRole('button', { name: 'More like Christmas Cookies' }))
    await waitFor(() =>
      expect(
        within(list)
          .getByRole('button', { name: 'More like Christmas Cookies' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    )
    fireEvent.click(
      within(list).getByRole('button', { name: 'Not interested in Christmas Cookies' }),
    )
    await waitFor(() => expect(within(list).queryByText('Christmas Cookies')).toBeNull())
    // Toasts from earlier tests may still be up: the newest is last.
    fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!)
    await waitFor(() => expect(h.posts.at(-1)).toEqual({ topic: 'christmas cookies', vote: 'up' }))
    await waitFor(() =>
      expect(
        within(list)
          .getByRole('button', { name: 'More like Christmas Cookies' })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    )
  })

  it('Undo after thumbs-down on an unvoted topic clears the vote', async () => {
    const h = host()
    renderTrending()
    const list = await topRows()
    fireEvent.click(within(list).getByRole('button', { name: 'Not interested in Ugly Jumpers' }))
    await waitFor(() => expect(within(list).queryByText('Ugly Jumpers')).toBeNull())
    // Toasts from earlier tests may still be up: the newest is last.
    fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' })).at(-1)!)
    await waitFor(() => expect(h.posts.at(-1)).toEqual({ topic: 'ugly jumpers', vote: 'clear' }))
    await waitFor(() => expect(within(list).getByText('Ugly Jumpers')).toBeTruthy())
  })
})
