/**
 * The editor's two modes, remembered on the device:
 * - `ai`: the preview, the shots and the chat; the AI does the editing.
 * - `pro`: the timeline and every tool, with the same chat one tap away.
 */
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

export type EditorMode = 'ai' | 'pro'

const KEY = 'rf.editorMode'

const saved = (): EditorMode => {
  try {
    return localStorage.getItem(KEY) === 'pro' ? 'pro' : 'ai'
  } catch {
    return 'ai'
  }
}

export const modeStore = createStore<{ mode: EditorMode }>()(() => ({ mode: saved() }))

export const useEditorMode = (): EditorMode => useStore(modeStore, (s) => s.mode)

export const setEditorMode = (mode: EditorMode): void => {
  modeStore.setState({ mode })
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    // Private windows: the choice lasts for this visit.
  }
}
