/**
 * The result line after Auto edit: the style it used, "Try another" (same style, new seed),
 * "Change something?" opens the reel chat, "Make another" starts a new reel from the same
 * media. Shown under the top bar until dismissed.
 */
import { MessagesSquare, CircleCheck, Copy, Music, Shuffle, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { useActivePanel, useEditor } from '@/state/selectors.ts'
import {
  swapSong,
  tryAnother,
  useAutoEditOnTop,
  useAutoEditSession,
} from '../panels/ai/autoedit/session.ts'
import { vibeById } from '../panels/ai/autoedit/style.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { useEditorMode } from '../mode.ts'
import { openReelChat } from './chat.ts'
import { selectedPreset, trendSource } from '../panels/ai/autoedit/creative.ts'
import { RemixButton } from './Remix.tsx'
import { RemakeSheet } from './RemakeSheet.tsx'

/** Buttons shared by the bar and the AI panel's Auto edit card. */
export function AutoEditFollowUps({ compact = false }: { compact?: boolean }) {
  const id = useEditor((s) => s.project?.id)
  const name = useEditor((s) => s.project?.name ?? '')
  const session = useAutoEditSession(id)
  const [remake, setRemake] = useState(false)
  const ai = useEditorMode() === 'ai'
  const chatting = useActivePanel() === ROOT_PANEL.chat
  if (!id) return null
  const project = { id, name }
  return (
    <>
      {!compact && session && <RemixButton session={session} />}
      {compact && !ai && !chatting && (
        <Button
          size="sm"
          variant="secondary"
          icon={<MessagesSquare size={16} />}
          onClick={() => openReelChat()}
          data-testid="autoedit-chat"
        >
          <span className="max-sm:sr-only">Change something?</span>
          <span aria-hidden className="sm:hidden">
            Edit
          </span>
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        icon={<Copy size={16} />}
        // A phone's bar has room for one main action; this one is also in the AI panel.
        className={compact ? 'max-md:hidden' : undefined}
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
  const onTop = useAutoEditOnTop()
  const [, force] = useState(0)
  if (!session || !projectId || dismissed.has(projectId)) return null
  const choices = session.result.creativeChoices
  const preset = choices && selectedPreset(choices)
  const source = trendSource(preset)
  return (
    <div
      className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-surface py-1 pr-1.5 pl-3"
      role="status"
      data-testid="autoedit-result"
    >
      <CircleCheck size={16} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-small font-medium">
        {source && (
          <span className="block truncate text-xs text-accent" data-testid="applied-format">
            {preset?.name.startsWith(source + ' ') ? preset.name : source + ' · ' + preset?.name}
          </span>
        )}
        <span data-testid="autoedit-style">{vibeById(session.result.style).label}</span>
        <span className="max-md:sr-only"> edit is ready</span>
        {session.result.music && (
          <span className="text-muted">
            {' · '}
            {session.result.music.addWhenPosting
              ? `cut to ${session.result.music.title}, add it in Instagram`
              : session.result.music.exactMatch
                ? `title and artist match · ${session.result.music.title}`
                : session.result.music.trendMatch
                  ? `similar track · ${session.result.music.title}`
                  : session.result.music.title}
          </span>
        )}
      </span>
      <RemixButton compact session={session} />
      {onTop && (
        <Button
          size="sm"
          variant="ghost"
          className="max-md:min-w-11"
          icon={<Shuffle size={16} />}
          onClick={() => tryAnother()}
          aria-label="Try another edit in this style"
          data-testid="autoedit-another-bar"
        >
          <span className="max-md:sr-only">Try another</span>
        </Button>
      )}
      {onTop &&
        session.result.music?.imported &&
        (session.result.musicChoices?.length ?? 0) > 1 && (
          <span className="relative shrink-0 max-md:grid max-md:size-11 max-md:place-items-center">
            <Music size={16} aria-hidden className="md:hidden" />
            <select
              aria-label="Swap song"
              data-testid="autoedit-swap-song"
              value={session.result.music.id ?? ''}
              onChange={(e) => {
                const t = session.result.musicChoices?.find((c) => c.id === e.target.value)
                if (t) swapSong(t)
              }}
              className="h-8 max-w-40 min-w-0 truncate rounded-md border border-line-strong bg-surface-2 px-2 text-small max-md:absolute max-md:inset-0 max-md:size-full max-md:opacity-0"
            >
              {session.result.musicChoices?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.bpm ? ` · ${Math.round(t.bpm)} BPM` : ''}
                </option>
              ))}
            </select>
          </span>
        )}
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
