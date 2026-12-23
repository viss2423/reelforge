/** "Use with my clips" applies the template, closes the sheet and says so. */
import { PackManifest, sec } from '@reelforge/core'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueryClient, qk } from '@/api/queries.ts'
import { toast } from '@/components/Toast.tsx'
import { TemplatesPanel } from '@/editor/panels/root/TemplatesPanel.tsx'
import { editorStore } from '@/state/editorStore.ts'
import { makeAsset, makeProject, videoClip } from '../../fixtures.ts'

vi.mock('@/components/Toast.tsx', () => ({
  toast: Object.assign(vi.fn<(m: string) => void>(), {
    success: vi.fn<(m: string) => void>(),
    error: vi.fn<(m: string) => void>(),
  }),
}))
afterEach(cleanup)

it('closes the sheet once the template is applied', async () => {
  editorStore.getState().load(
    makeProject({
      tracks: [{ id: 'main', kind: 'main', clips: [videoClip(0, sec(4), { assetId: 'a1' })] }],
    }),
    [makeAsset({ id: 'a1', duration: sec(10) })],
  )
  const qc = createQueryClient()
  qc.setQueryData(qk.packs, {
    index: { fonts: [] },
    manifests: [
      PackManifest.parse({
        id: 'pk',
        version: '1.0.0',
        name: 'Pack',
        curatedAt: '2026-11-01',
        templates: [
          {
            id: 'two',
            name: 'Two Cuts',
            trendScore: 90,
            slots: [{ duration: sec(1) }, { duration: sec(1) }],
          },
        ],
      }),
    ],
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TemplatesPanel />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /Two Cuts/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Use with my clips' }))
  expect(editorStore.getState().history.undoLabel).toBe('Template: Two Cuts')
  expect(toast.success).toHaveBeenCalledWith('Applied Two Cuts')
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Use with my clips' })).toBeNull(),
  )
})
