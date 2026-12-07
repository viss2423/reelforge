/**
 * The result line after Auto edit: the style it used, "Try another" (same style, new seed),
 * "Change something?" opens the reel chat, "Make another" starts a new reel from the same
 * media. Shown under the top bar until dismissed.
 */
import { MessagesSquare, CircleCheck, Copy, Shuffle, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { useActivePanel, useEditor } from '@/state/selectors.ts'
import { tryAnother, useAutoEditSession } from '../panels/ai/autoedit/session.ts'
import { vibeById } from '../panels/ai/autoedit/style.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { openReelChat } from './chat.ts'
import { RemakeSheet } from './RemakeSheet.tsx'

/** Buttons shared by the bar and the AI panel's Auto edit card. */
export function AutoEditFollowUps({ compact = false }: { compact?: boolean }) {
  const id = useEditor((s) => s.project?.id)
  const name = useEditor((s) => s.project?.name ?? '')
  const [remake, setRemake] = useState(false)
  if (!id) return null
  const project = { id, name }
  return (
    <>
      <Button
        size="sm"
        variant={compact ? 'primary' : 'secondary'}
        icon={<MessagesSquare size={16} />}
        onClick={() => openReelChat()}
        data-testid="autoedit-chat"
      >
        Change something?
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<Copy size={16} />}
        onClick={() => setRemake(true)}
        data-testid="autoedit-remake"
      >
        {compact ? 'Make another' : 'Make another reel from these'}
      </Button>
      {remake && (
        <RemakeSheet
          open
          projectId={project.id}
          projectName={project.name}
          onClose={() => setRemake(false)}
        />
      )}
    </>
  )
}

const dismissed = new Set<string>()

export function AutoEditResultBar() {
  const projectId = useEditor((s) => s.project?.id)
  const session = useAutoEditSession(projectId)
  const panel = useActivePanel()
  const [, force] = useState(0)
  if (!session || !projectId || dismissed.has(projectId) || panel === ROOT_PANEL.chat) return null
  return (
    <div
      className="flex items-center gap-2 border-b border-line bg-surface px-3 py-1.5"
      role="status"
      data-testid="autoedit-result"
    >
      <CircleCheck size={16} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-small font-medium">
        <span data-testid="autoedit-style">{vibeById(session.result.style).label}</span>
        <span className="max-sm:sr-only"> edit is ready</span>
      </span>
      <Button
        size="sm"
        variant="ghost"
        icon={<Shuffle size={16} />}
        onClick={() => tryAnother()}
        aria-label="Try another edit in this style"
        data-testid="autoedit-another-bar"
      >
        <span className="max-sm:sr-only">Try another</span>
      </Button>
      <AutoEditFollowUps compact />
      <IconButton
        size="sm"
        label="Dismiss"
        icon={<X size={16} />}
        onClick={() => {
          dismissed.add(projectId)
          force((n) => n + 1)
        }}
      />
    </div>
  )
}
