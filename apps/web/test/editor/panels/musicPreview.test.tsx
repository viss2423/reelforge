import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from '@/components/Toast.tsx'
import { MusicPreviewButton } from '@/editor/panels/MusicPreviewButton.tsx'
import { editorStore } from '@/state/editorStore.ts'

class Sample extends EventTarget {
  src = ''
  play(): Promise<void> {
    return Promise.resolve()
  }
  pause = vi.fn<() => void>()
  load = vi.fn<() => void>()
  removeAttribute = vi.fn<(name: string) => void>()
}

const view = (id: string) => <MusicPreviewButton track={{ id, title: id }} />
const play = (id: string) => fireEvent.click(screen.getByRole('button', { name: 'Preview ' + id }))

function setup() {
  const samples: Sample[] = []
  vi.stubGlobal('Audio', function () {
    const sample = new Sample()
    samples.push(sample)
    return sample
  })
  const rendered = render(view('A'))
  return {
    samples,
    play,
    change: (id: string) => rendered.rerender(view(id)),
    unmount: rendered.unmount,
  }
}

afterEach(() => editorStore.getState().setPlaying(false))

it('only fetches when tapped, pauses the reel and releases on song change or close', () => {
  const { samples, play, change, unmount } = setup()
  expect(samples).toHaveLength(0)
  editorStore.getState().setPlaying(true)
  play('A')
  const a = samples[0]!
  expect(a.src).toContain('/api/music/tracks/A/preview')
  expect(a.pause).not.toHaveBeenCalled()
  expect(editorStore.getState().playing).toBe(false)
  change('B')
  expect(a.pause).toHaveBeenCalledOnce()
  expect(a.removeAttribute).toHaveBeenCalledWith('src')
  expect(a.load).toHaveBeenCalledOnce()
  play('B')
  unmount()
  expect(samples[1]!.pause).toHaveBeenCalledOnce()
})

it('silences samples on a stop tap, timeline playback or page hide', () => {
  const { samples, play } = setup()
  play('A')
  fireEvent.click(screen.getByRole('button', { name: 'Stop preview of A' }))
  play('A')
  act(() => editorStore.getState().setPlaying(true))
  play('A')
  fireEvent(window, new Event('pagehide'))
  expect(samples).toHaveLength(3)
  for (const sample of samples) expect(sample.pause).toHaveBeenCalledOnce()
})

it('reports a failed sample once and ignores stale errors during the next play', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue(0)
  const { samples, play } = setup()
  vi.spyOn(Sample.prototype, 'play').mockRejectedValueOnce(new Error('Sample blocked'))
  play('A')
  await waitFor(() => expect(error).toHaveBeenCalledOnce())
  play('A')
  act(() => {
    samples[0]!.dispatchEvent(new Event('error'))
  })
  expect(error).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Stop preview of A' })).toBeTruthy()
  act(() => {
    samples[1]!.dispatchEvent(new Event('error'))
  })
  expect(error).toHaveBeenCalledTimes(2)
})
