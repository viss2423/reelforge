/**
 * The result line after Auto edit: the style it used, "Try another" (same style, new seed),
 * "Change something?" opens the reel chat, "Make another" starts a new reel from the same
 * media. Shown under the top bar until dismissed; phones have it in the header and the chat.
 */
import { MessagesSquare, CircleCheck, Copy, Music, Shuffle, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { useIsPhone } from '@/lib/useMediaQuery.ts'
import { useActivePanel, useEditor } from '@/state/selectors.ts'
import {
  swapSong,
  tryAnother,
  useAutoEditSession,
  type AutoEditSession,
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

/** The format Auto edit followed, e.g. "Instagram · Year in review". */
const formatOf = (session: AutoEditSession): string | undefined => {
  const choices = session.result.creativeChoices
  const preset = choices && selectedPreset(choices)
  const source = trendSource(preset)
  if (!source || !preset) return undefined
  return preset.name.startsWith(source + ' ') ? preset.name : `${source} · ${preset.name}`
}

/** The style and what became of the music. */
function ResultText({ session }: { session: AutoEditSession }) {
  const { music, style } = session.result
  return (
    <>
      <span data-testid="autoedit-style">{vibeById(style).label}</span>
      <span className="max-md:sr-only"> edit is ready</span>
      {music && (
        <span className="text-muted">
          {' · '}
          {music.addWhenPosting
            ? `cut to ${music.title}, add it in Instagram`
            : music.exactMatch
              ? `title and artist match · ${music.title}`
              : music.trendMatch
                ? `similar track · ${music.title}`
                : music.title}
        </span>
      )}
    </>
  )
}

/** What the last Auto edit made, as one quiet line above the chat (phones). */
export function AutoEditSummary() {
  const session = useAutoEditSession(useEditor((s) => s.project?.id))
  if (!session) return null
  const format = formatOf(session)
  return (
    <p className="truncate text-small font-medium" role="status">
      {format && <span data-testid="applied-format">{format} · </span>}
      <ResultText session={session} />
    </p>
  )
}

/** Phones have no row to spare for the result: its two actions sit in the header. */
export function AutoEditResultTools() {
  const session = useAutoEditSession(useEditor((s) => s.project?.id))
  if (!session) return null
  return (
    <div className="flex shrink-0 items-center" data-testid="autoedit-result">
      <RemixButton compact session={session} />
      <IconButton
        label="Try another edit in this style"
        icon={<Shuffle size={18} strokeWidth={1.75} />}
        onClick={() => tryAnother()}
        // Also in the Auto edit tray; the smallest phones have no room for it here.
        className="max-[389px]:hidden"
        data-testid="autoedit-another-bar"
      />
    </div>
  )
}

const dismissed = new Set<string>()

export function AutoEditResultBar() {
  const projectId = useEditor((s) => s.project?.id)
  const session = useAutoEditSession(projectId)
  const [, force] = useState(0)
  const phone = useIsPhone()
  if (phone || !session || !projectId || dismissed.has(projectId)) return null
  const format = formatOf(session)
  return (
    <div
      className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-surface py-1 pr-1.5 pl-3"
      role="status"
      data-testid="autoedit-result"
    >
      <CircleCheck size={16} aria-hidden className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 truncate text-small font-medium">
        {format && (
          <span className="block truncate text-xs text-accent" data-testid="applied-format">
            {format}
          </span>
        )}
        <ResultText session={session} />
      </span>
      <RemixButton compact session={session} />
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
      {session.result.music?.imported && (session.result.musicChoices?.length ?? 0) > 1 && (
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
