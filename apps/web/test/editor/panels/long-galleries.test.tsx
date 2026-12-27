/** Panels that offer the whole library draw a page of it, however many photos there are. */
import { sec, type MediaClip } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createQueryClient } from '@/api/queries.ts'
import { StickersPanel } from '@/editor/panels/root/StickersPanel.tsx'
import { BackgroundSection } from '@/editor/panels/sections/BackgroundSection.tsx'
import { ReplaceSection } from '@/editor/panels/sections/ReplaceSection.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject, videoClip } from '../../fixtures.ts'

const clip = {
  ...(videoClip(0, sec(2), { id: 'v', assetId: 'old' }) as MediaClip),
  background: { mode: 'image' as const, blur: 40, color: '#000000', feather: 0 },
}

beforeEach(() =>
  editorStore.getState().load(
    makeProject({ tracks: [{ id: 'main', kind: 'main', clips: [clip] }] }),
    Array.from({ length: 300 }, (_, i) =>
      makeAsset({ id: `p${i}`, name: `p${i}.jpg`, kind: 'image', duration: undefined }),
    ),
  ),
)
afterEach(cleanup)

it.each([
  ['Your images', <StickersPanel key="s" />],
  ['Background image', <BackgroundSection key="b" clip={clip} />],
  ['Library', <ReplaceSection key="r" clip={clip} />],
])('%s', (label, panel) => {
  render(<QueryClientProvider client={createQueryClient()}>{panel}</QueryClientProvider>)
  const pictures = () => screen.getByRole('group', { name: label }).querySelectorAll('img')
  expect(pictures()).toHaveLength(60)
  // Off the screen, a picture is not fetched either.
  for (const img of pictures()) expect(img.getAttribute('loading')).toBe('lazy')
  fireEvent.click(screen.getByRole('button', { name: 'Show more · 240 remaining' }))
  expect(pictures()).toHaveLength(120)
  within(screen.getByRole('group', { name: label })).getByLabelText('p119.jpg')
})
