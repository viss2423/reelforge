import { beforeEach, describe, expect, it } from 'vitest'
import { isQuickTool, requestAiTool, takePendingAiTool } from '@/editor/panels/ai/pendingTool.ts'
import { ROOT_PANEL } from '@/editor/panels/panelIds.ts'
import { editorStore } from '@/state/editorStore.ts'

describe('quick tools (Home → editor on an AI tool)', () => {
  beforeEach(() => {
    takePendingAiTool()
    editorStore.getState().setActivePanel(null)
  })

  it('accepts only the tools Home offers', () => {
    expect(isQuickTool('captions')).toBe(true)
    expect(isQuickTool('silence')).toBe(true)
    expect(isQuickTool('reframe')).toBe(true)
    expect(isQuickTool('voice')).toBe(true)
    expect(isQuickTool('magic')).toBe(false)
    expect(isQuickTool(null)).toBe(false)
  })

  it('opens the AI panel on the tool, once', () => {
    requestAiTool('silence')
    expect(editorStore.getState().activePanel).toBe(ROOT_PANEL.ai)
    expect(takePendingAiTool()).toBe('silence')
    // Reopening the panel later starts at the list again.
    expect(takePendingAiTool()).toBeNull()
  })
})
