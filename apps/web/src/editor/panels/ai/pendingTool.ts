/**
 * Hand-off from Home's quick tools ("Auto captions", "Remove silences" …) to the editor:
 * Home opens `/p/:id?tool=<id>`, the editor opens the AI panel on that tool's view.
 */
import { useEffect } from 'react'
import { useSearchParams } from 'react-router'
import { editorStore, type EditorStoreApi } from '@/state/editorStore.ts'
import { ROOT_PANEL } from '../panelIds.ts'
import type { MagicToolId } from './ask.ts'

/** Tools Home can open straight into (they work on whatever clips the project has). */
export const QUICK_TOOLS = ['captions', 'silence', 'reframe', 'voice'] as const
export type QuickToolId = (typeof QUICK_TOOLS)[number]

export const isQuickTool = (v: string | null): v is QuickToolId =>
  v !== null && (QUICK_TOOLS as readonly string[]).includes(v)

let pending: MagicToolId | null = null

/** Opens the AI panel on `id`'s view. */
export const requestAiTool = (id: MagicToolId, store: EditorStoreApi = editorStore): void => {
  pending = id
  store.getState().setActivePanel(ROOT_PANEL.ai)
}

/** The AI panel's initial view (consumed once). */
export const takePendingAiTool = (): MagicToolId | null => {
  const id = pending
  pending = null
  return id
}

/** Reads `?tool=` once the editor is up, opens that tool and drops the parameter. */
export const useQuickToolLauncher = (): void => {
  const [params, setParams] = useSearchParams()
  const tool = params.get('tool')
  useEffect(() => {
    if (!isQuickTool(tool)) return
    requestAiTool(tool)
    setParams(
      (p) => {
        p.delete('tool')
        return p
      },
      { replace: true },
    )
  }, [tool, setParams])
}
