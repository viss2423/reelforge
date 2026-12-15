import { useState } from 'react'
import { editorStore } from '@/state/editorStore.ts'
import { useProjectName } from '@/state/selectors.ts'

/**
 * Editable project name, styled as the screen title (tap to rename); commits on blur/Enter
 * as one undo step. The input sizes to its text (an invisible twin sets the width), so the
 * save dot sits right after the name.
 */
export function ProjectName() {
  const name = useProjectName()
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? name
  const commit = () => {
    const next = draft?.trim()
    setDraft(null)
    if (next && next !== name) {
      editorStore.getState().dispatch('Rename project', (d) => {
        d.name = next.slice(0, 200)
      })
    }
  }
  return (
    <span className="relative inline-grid max-w-full min-w-0 shrink grid-cols-1">
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 overflow-hidden px-2 text-headline whitespace-pre"
      >
        {value || ' '}
      </span>
      <input
        aria-label="Project name"
        title="Rename"
        value={value}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setDraft(null)
            requestAnimationFrame(() => (e.target as HTMLInputElement).blur())
          }
        }}
        maxLength={200}
        className="col-start-1 row-start-1 h-9 w-full min-w-0 truncate rounded-lg bg-transparent px-2 text-headline outline-none transition-colors duration-150 hover:bg-surface-2 focus:bg-surface-2"
      />
    </span>
  )
}
