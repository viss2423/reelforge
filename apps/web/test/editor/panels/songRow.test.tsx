import type { LibraryTrack } from '@reelforge/core'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SongRow } from '@/editor/panels/root/SongList.tsx'

const song = (over: Partial<LibraryTrack>): LibraryTrack => ({
  id: 'x:1',
  source: 'x',
  title: 'Tu',
  artist: 'Somebody',
  licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
  duration: 247_000_000,
  tags: [],
  genres: [],
  cached: false,
  analyzed: false,
  ...over,
})

it('says before a song is taken that a post with it may be claimed, and only then', () => {
  const row = (t: LibraryTrack) => <SongRow track={t} onAdd={() => undefined} busy={false} />
  const { rerender } = render(row(song({ mayClaim: true })))
  screen.getByText('May get an automatic copyright claim on Instagram')
  rerender(row(song({})))
  expect(screen.queryByText(/copyright claim/)).toBeNull()
})
