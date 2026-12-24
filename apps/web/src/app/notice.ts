/**
 * One standing notice about this device ("not fully set up"). It is a state, not an event: it
 * waits in its own row under a screen's header until it is dealt with, and covers nothing.
 */
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

export interface Notice {
  title: string
  description: string
  action: { label: string; onClick: () => void }
}

const store = createStore<{ notice: Notice | null }>()(() => ({ notice: null }))

export const setNotice = (notice: Notice | null): void => store.setState({ notice })
export const useNotice = (): Notice | null => useStore(store, (s) => s.notice)
