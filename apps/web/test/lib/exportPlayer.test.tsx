import { cleanup, render } from '@testing-library/react'
import type { Job } from '@reelforge/core'
import { afterEach, expect, it } from 'vitest'
import { ExportPlayer } from '@/exports/ExportResult.tsx'

afterEach(cleanup)

const shown = (result: object) => {
  const job = { id: 'j1', status: 'done', result } as unknown as Job
  const { container } = render(<ExportPlayer job={job} poster="/api/assets/a1/poster.jpg" />)
  return container.querySelector('video')!.getAttribute('poster')
}

it('shows a picture of the video itself, not a photo in another shape', () => {
  expect(shown({ size: 1, poster: '/exports/j1.jpg' })).toBe('/api/exports/j1/poster.jpg')
  expect(shown({ size: 1 })).toBe('/api/assets/a1/poster.jpg')
})
