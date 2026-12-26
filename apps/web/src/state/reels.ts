/**
 * The reels the host makes by itself, as it last said: how far each is, and what to tell about
 * it. Home and the editor read the same record, so they never say different things.
 */
import { unreadableNote, type Project, type ReelStatus } from '@reelforge/core'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

export const reelsStore = createStore<Readonly<Record<string, ReelStatus>>>()(() => ({}))

export const noteReel = (s: ReelStatus): void => {
  const known = reelsStore.getState()[s.projectId]
  // An answer can arrive after the news that overtook it.
  if (known?.run === s.run && known.since > s.since) return
  reelsStore.setState({ [s.projectId]: s })
}

export const reelOf = (projectId: string): ReelStatus | undefined =>
  reelsStore.getState()[projectId]

export const useReel = (projectId: string | null | undefined): ReelStatus | undefined =>
  useStore(reelsStore, (s) => (projectId ? s[projectId] : undefined))

/** The host has finished a newer version of the reel than the one that is open. */
export const isBehind = (open: Pick<Project, 'id' | 'revision'> | null): boolean => {
  const s = open ? reelOf(open.id) : undefined
  return s?.state === 'ready' && s.revision !== undefined && open!.revision < s.revision
}

/** What the open reel had to be made without. Nothing once the creator has gone on with it. */
export const lostFrom = (open: Pick<Project, 'id' | 'revision'> | null): string | undefined => {
  const s = open ? reelOf(open.id) : undefined
  return s?.state === 'ready' && s.revision !== undefined && open!.revision <= s.revision
    ? unreadableNote(s.clips?.lost)
    : undefined
}

/** "About 40 s left", in steps a person would use. */
export const timeLeft = (s: ReelStatus): string | undefined => {
  if (s.state !== 'working') return undefined
  if (s.late) return 'Taking longer than usual'
  if (s.eta === undefined) return undefined
  if (s.eta <= 5) return 'A few seconds left'
  if (s.eta <= 55) return `About ${Math.ceil(s.eta / 5) * 5} s left`
  return `About ${Math.max(1, Math.round(s.eta / 60))} min left`
}
