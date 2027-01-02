/**
 * The result line after Auto edit: the style it used, "Try another" (same style, new seed),
 * "Change something?" opens the reel chat, "Make another" starts a new reel from the same
 * media. Shown under the top bar until dismissed; phones have it in the header and the chat.
 */
import { distinctSources, reelLength, type Project } from '@reelforge/core'
import { MessagesSquare, CircleCheck, Copy, Shuffle, X } from 'lucide-react'
import { useState } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { cn } from '@/lib/cn.ts'
import { useIsPhone } from '@/lib/useMediaQuery.ts'
import { lostFrom, useReel } from '@/state/reels.ts'
import { useActivePanel, useEditor } from '@/state/selectors.ts'
import {
  swapSong,
  tryAnother,
  useAutoEditOnTop,
  useAutoEditSession,
  type AutoEditSession,
} from '../panels/ai/autoedit/session.ts'
import { vibeById } from '../panels/ai/autoedit/style.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { mainMediaClips } from '../panels/model/draft.ts'
import { useEditorMode } from '../mode.ts'
import { openReelChat } from './chat.ts'
import { activeConcept, selectedPreset, trendSource } from '../panels/ai/autoedit/creative.ts'
import { RemixButton } from './Remix.tsx'
import { RemakeSheet } from './RemakeSheet.tsx'

/** The song under the edit; choosing another one replaces it. */
function SwapSong({ session, wide = false }: { session: AutoEditSession; wide?: boolean }) {
  const { music, musicChoices = [] } = session.result
  const onTop = useAutoEditOnTop()
  if (!onTop || !music?.imported || musicChoices.length < 2) return null
  return (
    <select
      aria-label="Swap song"
      data-testid="autoedit-swap-song"
      value={music.id ?? ''}
      onChange={(e) => {
        const t = musicChoices.find((c) => c.id === e.target.value)
        if (t) swapSong(t)
      }}
      className={cn(
        'min-w-0 truncate rounded-md border border-line-strong bg-surface-2 px-2 text-small',
        wide ? 'h-11 w-full' : 'h-8 max-w-40',
      )}
    >
      {musicChoices.map((t) => (
        <option key={t.id} value={t.id}>
          {t.title}
          {t.bpm ? ` · ${Math.round(t.bpm)} BPM` : ''}
        </option>
      ))}
    </select>
  )
}

/** Buttons shared by the bar and the AI panel's Auto edit card. */
export function AutoEditFollowUps({ compact = false }: { compact?: boolean }) {
  const id = useEditor((s) => s.project?.id)
  const name = useEditor((s) => s.project?.name ?? '')
  const session = useAutoEditSession(id)
  const [remake, setRemake] = useState(false)
  const ai = useEditorMode() === 'ai'
  const chatting = useActivePanel() === ROOT_PANEL.chat
  const phone = useIsPhone()
  if (!id) return null
  const project = { id, name }
  return (
    <>
      {/* A wide window has the song in its bar. */}
      {!compact && phone && session && <SwapSong session={session} wide />}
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
  const concept = choices && activeConcept(choices)
  if (concept) return choices.ideas.find((i) => i.id === concept.id)?.name
  const preset = choices && selectedPreset(choices)
  const source = trendSource(preset)
  if (!source || !preset) return undefined
  return preset.name.startsWith(source + ' ') ? preset.name : `${source} · ${preset.name}`
}

/** Clips the reel had to do without: that comes before everything else about it. */
const useLost = (): string | undefined => {
  const id = useEditor((s) => s.project?.id)
  useReel(id)
  return useEditor((s) => lostFrom(s.project))
}

/** The style and what became of the music. */
function ResultText({ session }: { session: AutoEditSession }) {
  const { music, style } = session.result
  const lost = useLost()
  if (lost) return <span data-testid="autoedit-lost">{lost}</span>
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
  const lost = useLost()
  if (!session) return null
  const format = lost ? undefined : formatOf(session)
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
  const onTop = useAutoEditOnTop()
  if (!session) return null
  return (
    <div className="flex shrink-0 items-center" data-testid="autoedit-result">
      <RemixButton compact session={session} />
      {onTop && (
        <IconButton
          label="Try another edit in this style"
          icon={<Shuffle size={18} strokeWidth={1.75} />}
          onClick={() => tryAnother()}
          // Also in the Auto edit tray; the smallest phones have no room for it here.
          className="max-[389px]:hidden"
          data-testid="autoedit-another-bar"
        />
      )}
    </div>
  )
}

/** Projects whose result bar was closed (while the app is open). */
const dismissed = createStore<{ ids: readonly string[] }>()(() => ({ ids: [] }))

/** Only claim a shortage when we know the lengths of all the source videos. */
const shortFootage = (session: AutoEditSession, project: Project): string | undefined => {
  const target = session.result.variants[session.active]?.plan.creative?.target
  // Ignore sub-second differences from beat alignment and frame rounding.
  if (!target || reelLength(project) >= target - 500_000) return
  let available = 0
  for (const { assetId } of distinctSources(mainMediaClips(project))) {
    const asset = session.result.assets[assetId]
    if (asset?.kind !== 'video' || !asset.duration) return
    available += asset.duration
  }
  if (!available || available >= target - 500_000) return
  return `${Math.round(available / 100_000) / 10} s of footage. Add clips for ${target / 1_000_000} s.`
}

export function AutoEditResultBar() {
  const projectId = useEditor((s) => s.project?.id)
  const session = useAutoEditSession(projectId)
  const closed = useStore(dismissed, (s) => !!projectId && s.ids.includes(projectId))
  const phone = useIsPhone()
  const onTop = useAutoEditOnTop()
  const lost = useLost()
  const project = useEditor((s) => (onTop && session && !closed ? s.project : null))
  if (!session || !projectId || closed) return null
  const short = project && !lost ? shortFootage(session, project) : undefined
  if (phone && !short) return null
  const dismiss = (
    <IconButton
      size="sm"
      label="Dismiss"
      icon={<X size={16} />}
      onClick={() => dismissed.setState((s) => ({ ids: [...s.ids, projectId] }))}
    />
  )
  if (phone)
    return (
      <div role="status" className="flex shrink-0 items-center gap-1 bg-surface pl-3 text-small">
        <span className="flex-1">{short}</span>
        {dismiss}
      </div>
    )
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
        {short ?? <ResultText session={session} />}
      </span>
      <RemixButton compact session={session} />
      {onTop && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Shuffle size={16} />}
          onClick={() => tryAnother()}
          aria-label="Try another edit in this style"
          data-testid="autoedit-another-bar"
        >
          Try another
        </Button>
      )}
      <SwapSong session={session} />
      <AutoEditFollowUps compact />
      {dismiss}
    </div>
  )
}
