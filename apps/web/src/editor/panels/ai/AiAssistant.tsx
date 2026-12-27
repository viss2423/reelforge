/**
 * The language-model half of the AI panel: the Auto edit hero (with its versions and the
 * trending sound to add when posting) and the copywriter's result. Tools that need the
 * local model say so and stay disabled without it; Auto edit still works (heuristic).
 */
import { spokenLanguage, type TrendRecipe } from '@reelforge/core'
import { ClipboardCopy, Info, Plus, Shuffle } from 'lucide-react'
import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { api } from '@/api/index.ts'
import { useSystem } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { LengthPicker } from '@/components/LengthPicker.tsx'
import { toast } from '@/components/Toast.tsx'
import { useHashtags } from '@/exports/hashtags.ts'
import { useEditor } from '@/state/selectors.ts'
import { usePacksData } from '../hooks.ts'
import { Chips } from '../ui.tsx'
import { startReel } from './autoedit/host.ts'
import { asksLanguageModel } from './autoedit/model.ts'
import {
  switchVariant,
  tryAnother,
  useAutoEditOnTop,
  useAutoEditSession,
} from './autoedit/session.ts'
import { VIBES, vibeById } from './autoedit/style.ts'
import { insertHookText, useCopyResult } from './llmtools.ts'
import { useAiTask } from './tasks.ts'
import { AutoEditFollowUps } from '../../chat/AutoEditResult.tsx'

/** The last choice, kept while the app is open ("again, but 5 s"). */
export const autoEditChoice = createStore<{ seconds: number; vibe: string }>()(() => ({
  seconds: 15,
  vibe: VIBES[0]!.id,
}))
const VIBE_OPTIONS = VIBES.map((v) => ({ value: v.id, label: v.label }))

/** Whether the host has the language model (undefined while loading). */
export const useLlmInstalled = (): boolean | undefined => {
  const s = useSystem()
  return s.isPending ? undefined : (s.data?.llm?.installed ?? false)
}

/** Whether the host has the Clean voice model (DeepFilterNet3); undefined while loading. */
export const useCleanVoiceInstalled = (): boolean | undefined => {
  const s = useSystem()
  return s.isPending ? undefined : (s.data?.aiModels?.cleanVoice ?? false)
}

/** How to get the model (shown on request, not as a paragraph in the panel). */
export const NO_LLM_HINT =
  'Run `pnpm bootstrap` on the computer that runs ReelForge, then restart ReelForge.'

/** One line saying a tool needs the local model, with the setup steps behind ⓘ. */
export function NeedsModel({ text = 'Needs the local AI model.' }: { text?: string }) {
  return (
    <p className="flex min-h-11 items-center gap-1 text-small text-muted">
      <span>{text}</span>
      <button
        type="button"
        aria-label="How to install the AI model"
        className="grid size-11 shrink-0 place-items-center rounded-lg hover:text-fg"
        onClick={() => toast('Install the AI model', { description: NO_LLM_HINT })}
      >
        <Info size={16} />
      </button>
    </p>
  )
}

/** Switch between the alternatives the last Auto edit produced, or reshuffle the style. */
function Variants() {
  const projectId = useEditor((s) => s.project?.id)
  const session = useAutoEditSession(projectId)
  const onTop = useAutoEditOnTop()
  if (!session || !onTop) return null
  return (
    <div className="flex flex-col gap-1.5" data-testid="autoedit-variants">
      <span className="text-overline text-muted">
        {vibeById(session.result.style).label} edit · try another version
      </span>
      {session.result.variants.length > 1 && (
        <Chips
          label="Auto edit version"
          options={session.result.variants.map((v, i) => ({ value: String(i), label: v.label }))}
          value={String(session.active)}
          onChange={(v) => switchVariant(Number(v))}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        icon={<Shuffle size={16} />}
        onClick={() => tryAnother()}
        data-testid="autoedit-another"
      >
        Try another
      </Button>
    </div>
  )
}

/** The trending sound to add when posting (copy the name; nothing is bundled or generated). */
function TrendingSoundCard() {
  const projectId = useEditor((s) => s.project?.id)
  const edit = useAutoEditSession(projectId)?.result
  const sound = edit?.music?.imported ? undefined : edit?.trendingSound
  if (!sound) return null
  const label = sound.artist ? `${sound.name} — ${sound.artist}` : sound.name
  return (
    <div
      className="flex items-center gap-2 rounded-xl bg-surface-2 py-1.5 pr-1.5 pl-3"
      data-testid="trending-sound"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs text-muted">Add when posting</span>
        <span className="truncate text-small font-medium">{label}</span>
      </span>
      <Button
        size="sm"
        variant="ghost"
        icon={<ClipboardCopy size={14} />}
        onClick={() => void copyText(label, 'Sound name')}
      >
        Copy
      </Button>
    </div>
  )
}

/** One row on phones: what Auto edit will do (tap to change it), and the button that does it. */
export function AutoEditRow({ onOptions }: { onOptions: () => void }) {
  const { seconds, vibe } = useStore(autoEditChoice)
  return (
    <section aria-label="Auto edit" className="flex gap-2">
      <Button
        className="shrink-0 px-3.5! text-small"
        aria-label={`Length and style: ${seconds} s, ${vibeById(vibe).label}`}
        onClick={onOptions}
        data-testid="autoedit-options"
      >
        {seconds} s · {vibeById(vibe).label}
      </Button>
      <StartButton className="flex-1" />
    </section>
  )
}

/** Starts Auto edit with the chosen length and style, cut to `recipe` when one was picked. */
export function useStartAutoEdit(): (recipe?: TrendRecipe) => void {
  const packs = usePacksData()
  const llm = useLlmInstalled()
  const cleanVoice = useCleanVoiceInstalled()
  const language = useEditor((s) => spokenLanguage(s.project))
  return (recipe) => {
    // Read at the tap: always what was chosen last.
    const { seconds, vibe } = autoEditChoice.getState()
    startReel({
      target: seconds,
      vibe,
      language,
      llm: llm === true,
      // Talking footage gets studio-clean speech when the host has the model.
      ...(cleanVoice ? { cleanVoice: true } : {}),
      ...(packs ? { packs } : {}),
      ...(recipe ? { recipe } : {}),
    })
  }
}

/** Runs Auto edit with the chosen length and style. */
function StartButton({
  onStart,
  className,
  size = 'md',
}: {
  onStart?: (() => void) | undefined
  className?: string
  size?: 'md' | 'lg'
}) {
  const start = useStartAutoEdit()
  const running = useAiTask('autoedit')?.status === 'running'
  return (
    <Button
      variant="primary"
      size={size}
      className={className}
      data-autoedit-start
      loading={running}
      onClick={() => {
        onStart?.()
        start()
      }}
    >
      Edit my reel
    </Button>
  )
}

/** Auto edit, in the chat: length, style and one button. */
export function AutoEditCard({ onStart }: { onStart?: () => void }) {
  const llm = useLlmInstalled()
  const { seconds, vibe } = useStore(autoEditChoice)
  const clips = useEditor((s) => s.project?.tracks.find((t) => t.kind === 'main')?.clips)
  const asks = asksLanguageModel({
    vibe,
    footage: clips?.some((c) => c.type === 'video') ?? false,
    photos: new Set(clips?.flatMap((c) => (c.type === 'image' ? [c.assetId] : []))).size,
  })
  useEffect(() => {
    if (llm && asks) void api.warmAi()
  }, [llm, asks])
  const hasSession = useAutoEditSession(useEditor((s) => s.project?.id)) !== null
  return (
    <section
      aria-label="Auto edit"
      className="flex flex-col gap-3 [@media(max-height:640px)]:gap-1"
    >
      <LengthPicker value={seconds} onChange={(n) => autoEditChoice.setState({ seconds: n })} />
      <Chips
        label="Style"
        options={VIBE_OPTIONS}
        value={vibe}
        onChange={(v) => autoEditChoice.setState({ vibe: v })}
      />
      <StartButton onStart={onStart} size="lg" className="w-full max-lg:h-12" />
      <Variants />
      {hasSession && (
        <div className="flex flex-wrap gap-2" data-testid="autoedit-followups">
          <AutoEditFollowUps />
        </div>
      )}
      <TrendingSoundCard />
    </section>
  )
}

export const copyText = async (text: string, what: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(text)
    toast(`${what} copied`, { tone: 'success' })
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}`)
  }
}

/** Hook titles to insert, the post caption and hashtags to copy. */
export function CopyResult() {
  const projectId = useEditor((s) => s.project?.id)
  const copy = useCopyResult(projectId)
  const tags = useHashtags(copy?.hashtags)
  const packs = usePacksData()
  if (!copy) return null
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-surface-2 p-3" data-testid="copy-result">
      <span className="text-overline text-muted">Hooks</span>
      {copy.hooks.map((h) => (
        <div key={h} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 text-small font-medium">{h}</span>
          <Button
            size="sm"
            variant="ghost"
            icon={<Plus size={14} />}
            aria-label={`Insert “${h}”`}
            onClick={() => {
              insertHookText(h, packs)
              toast('Hook text added', { tone: 'success' })
            }}
          >
            Insert
          </Button>
        </div>
      ))}
      {copy.caption && <p className="mt-1 text-sm">{copy.caption}</p>}
      {tags.length > 0 && <p className="text-sm text-accent">{tags.join(' ')}</p>}
      <div className="flex gap-2">
        <Button
          size="sm"
          block
          icon={<ClipboardCopy size={14} />}
          onClick={() => void copyText(copy.caption, 'Caption')}
        >
          Copy caption
        </Button>
        {tags.length > 0 && (
          <Button
            size="sm"
            block
            icon={<ClipboardCopy size={14} />}
            onClick={() => void copyText(tags.join(' '), 'Hashtags')}
          >
            Copy hashtags
          </Button>
        )}
      </div>
    </div>
  )
}
