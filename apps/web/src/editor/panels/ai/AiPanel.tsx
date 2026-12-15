/**
 * AI: Auto edit, then a list of tools named by what they do (glyph, outcome, one line and a
 * rough time). A row opens its options in a nested view; running tasks show as slim rows
 * pinned on top; "Ask to edit" plans edits from a short request (or opens the right tool). Every tool runs on
 * the host, can be cancelled or retried, and lands as a single undo step.
 */
import { spokenLanguage, type AudioClip, type MediaClip } from '@reelforge/core'
import {
  AudioLines,
  AudioWaveform,
  Captions,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Eraser,
  FileText,
  Film,
  Languages,
  Highlighter,
  ListChecks,
  MessageSquareX,
  Mic,
  Music,
  PenLine,
  ScanFace,
  ScissorsLineDashed,
  ZoomIn,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/Button.tsx'
import { ProgressRing } from '@/components/ProgressRing.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { haptic } from '@/lib/haptics.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor, useEditorShallow } from '@/state/selectors.ts'
import { usePacksData } from '../hooks.ts'
import { edit } from '../model/commands.ts'
import { hasAudio, isAudioClip, isVideo, mainClipAt, mainMediaClips } from '../model/draft.ts'
import { setAudio } from '../model/edits.ts'
import { CLIP_PANEL, ROOT_PANEL } from '../panelIds.ts'
import { Chips, Hint, PanelBody, Toggle } from '../ui.tsx'
import {
  AutoEditHero,
  CopyResult,
  NeedsModel,
  useCleanVoiceInstalled,
  useLlmInstalled,
} from './AiAssistant.tsx'
import { type MagicToolId } from './ask.ts'
import { AskBar } from './AskBar.tsx'
import { ShortsTool, TranslateTool, ZoomTool } from './ProTools.tsx'
import { TARGETS } from './autoedit/flow.ts'
import { landscapeClips, musicClips, type BeatCut } from './flows.ts'
import {
  captionStyleFor,
  startBeatSync,
  startCleanVoice,
  startCaptions,
  startFillers,
  startMagic,
  startReframe,
  startScenes,
  startSilence,
} from './launch.ts'
import { startBestMoments, startCopywriter, startImproveCaptions } from './llmtools.ts'
import { useAiTask, type AiTaskId } from './tasks.ts'
import { TaskStrip } from './TaskStrip.tsx'
import { takePendingAiTool } from './pendingTool.ts'

/** Pause lengths offered for silence removal (µs). */
const PACES = [
  { value: 'natural', label: 'Natural', minSilence: 700_000 },
  { value: 'tight', label: 'Tight', minSilence: 400_000 },
  { value: 'fast', label: 'Fast', minSilence: 200_000 },
] as const
type Pace = (typeof PACES)[number]['value']

/** Camera tracking strength for auto reframe. */
const TRACKING = [
  { value: 'calm', label: 'Calm', strength: 0.15 },
  { value: 'balanced', label: 'Balanced', strength: 0.5 },
  { value: 'tight', label: 'Tight', strength: 0.85 },
] as const
type Tracking = (typeof TRACKING)[number]['value']

const CUTS: ReadonlyArray<{ value: BeatCut; label: string }> = [
  { value: 'beat', label: 'Beat' },
  { value: 'beat2', label: '2 beats' },
  { value: 'bar', label: 'Bar' },
  { value: 'bar2', label: '2 bars' },
]

const TARGET_OPTIONS = TARGETS.map((t) => ({ value: String(t), label: `${t} s` }))

interface ToolDef {
  id: MagicToolId
  /** What it does, as the row's title. */
  label: string
  /** One line under the title. */
  blurb: string
  /** Rough time on a typical 30–60 s reel (it depends on the clips). */
  eta: string
  icon: ReactNode
  /** The AI task the tool runs (drives the row's status). */
  task?: AiTaskId
  needsModel?: boolean
}

const TOOLS: readonly ToolDef[] = [
  {
    id: 'captions',
    label: 'Auto captions',
    blurb: 'Word-by-word captions in the trending style',
    eta: '~20 s',
    icon: <Captions size={20} strokeWidth={1.75} />,
    task: 'captions',
  },
  {
    id: 'silence',
    label: 'Remove silences',
    blurb: 'Cuts the pauses; you see what it saves first',
    eta: '~10 s',
    icon: <AudioWaveform size={20} strokeWidth={1.75} />,
    task: 'silence',
  },
  {
    id: 'copy',
    label: 'Hook & caption',
    blurb: 'Hook titles, a post caption and hashtags',
    eta: '~15 s',
    icon: <PenLine size={20} strokeWidth={1.75} />,
    task: 'copy',
    needsModel: true,
  },
  {
    id: 'beats',
    label: 'Beat sync',
    blurb: 'Cuts your clips on the beat of the music',
    eta: '~5 s',
    icon: <AudioLines size={20} strokeWidth={1.75} />,
    task: 'beats',
  },
  {
    id: 'reframe',
    label: 'Auto reframe',
    blurb: 'Follows the subject when landscape goes 9:16',
    eta: '~1 min',
    icon: <ScanFace size={20} strokeWidth={1.75} />,
    task: 'reframe',
  },
  {
    id: 'removebg',
    label: 'Remove background',
    blurb: 'Cuts the subject out of the clip',
    eta: '~1 min',
    icon: <Eraser size={20} strokeWidth={1.75} />,
  },
  // Behind "More tools".
  {
    id: 'voice',
    label: 'Clean audio',
    blurb: 'AI clean voice, less background noise',
    eta: '~20 s',
    icon: <Mic size={20} strokeWidth={1.75} />,
  },
  {
    id: 'highlights',
    label: 'Best moments',
    blurb: 'Keeps the hook and the strongest moments',
    eta: '~20 s',
    icon: <Crosshair size={20} strokeWidth={1.75} />,
    task: 'highlights',
  },
  {
    id: 'fillers',
    label: 'Remove filler words',
    blurb: 'Cuts the “um”s and “uh”s',
    eta: '~20 s',
    icon: <MessageSquareX size={20} strokeWidth={1.75} />,
    task: 'fillers',
  },
  {
    id: 'scenes',
    label: 'Split scenes',
    blurb: 'Splits long takes into shots',
    eta: '~10 s',
    icon: <ScissorsLineDashed size={20} strokeWidth={1.75} />,
    task: 'scenes',
  },
  {
    id: 'emphasis',
    label: 'Highlight key words',
    blurb: 'Colours key words, adds emoji and chapters',
    eta: '~15 s',
    icon: <Highlighter size={20} strokeWidth={1.75} />,
    task: 'emphasis',
    needsModel: true,
  },
  {
    id: 'zoom',
    label: 'Auto zoom',
    blurb: 'Punch-in zooms on the key words',
    eta: '~5 s',
    icon: <ZoomIn size={20} strokeWidth={1.75} />,
    task: 'zoom',
  },
  {
    id: 'transcript',
    label: 'Transcript',
    blurb: 'Edit the video by deleting words',
    eta: 'Instant',
    icon: <FileText size={20} strokeWidth={1.75} />,
  },
  {
    id: 'translate',
    label: 'Translate',
    blurb: 'Captions in another language, same timing',
    eta: '~1 min',
    icon: <Languages size={20} strokeWidth={1.75} />,
    task: 'translate',
    needsModel: true,
  },
  {
    id: 'shorts',
    label: 'Shorts',
    blurb: 'Several scored shorts from one long video',
    eta: '~1 min',
    icon: <Film size={20} strokeWidth={1.75} />,
    task: 'shorts',
  },
  {
    id: 'magic',
    label: 'Quick clean',
    blurb: 'Silences, fillers, beat sync and captions in one go',
    eta: '~1 min',
    icon: <ListChecks size={20} strokeWidth={1.75} />,
    task: 'magic',
  },
]

/** Rows shown before "More tools". */
const FIRST = 6

const toolById = (id: MagicToolId): ToolDef => TOOLS.find((t) => t.id === id)!

/* ------------------------------------------------------------------ shared bits */

/** The tool's one action (it starts a long job), busy while its task runs. */
function Action({
  task,
  icon,
  children,
  disabled,
  onClick,
}: {
  task?: AiTaskId | undefined
  icon?: ReactNode
  children: string
  disabled?: boolean
  onClick: () => void
}) {
  const state = useAiTask(task ?? 'magic')
  const running = !!task && state?.status === 'running'
  return (
    <Button
      variant="primary"
      size="lg"
      block
      icon={icon}
      loading={running}
      disabled={disabled}
      onClick={() => {
        haptic(8)
        onClick()
      }}
    >
      {children}
    </Button>
  )
}

const NO_CLIPS: readonly (MediaClip | AudioClip)[] = []

/** Speech-carrying clips the voice toggles apply to (main/overlay video and voiceovers). */
const useVoiceClips = () =>
  useEditorShallow((s) => {
    if (!s.project) return NO_CLIPS
    const out: (MediaClip | AudioClip)[] = []
    for (const t of s.project.tracks)
      for (const c of t.clips) {
        if (isVideo(c) && t.kind !== 'audio') out.push(c)
        else if (isAudioClip(c) && c.role === 'voiceover') out.push(c)
      }
    return out
  })

/* ------------------------------------------------------------------ tool views */

function VoiceTool() {
  const clips = useVoiceClips()
  const ids = clips.map((c) => c.id)
  const installed = useCleanVoiceInstalled()
  const task = useAiTask('voice')
  const all = (k: 'enhanceVoice' | 'denoise' | 'cleanVoice') =>
    clips.length > 0 && clips.every((c) => hasAudio(c) && c.audio[k])
  return (
    <div className="flex flex-col gap-1">
      <Toggle
        label="Clean voice"
        description={
          task?.status === 'running'
            ? 'Cleaning on your computer…'
            : 'AI removes noise, wind and room echo from speech'
        }
        disabled={clips.length === 0 || installed !== true || task?.status === 'running'}
        checked={all('cleanVoice')}
        onChange={(on) =>
          on
            ? startCleanVoice(ids)
            : edit('Clean voice off', (d) => setAudio(d, ids, { cleanVoice: false }))
        }
      />
      {installed === false && <NeedsModel text="Clean voice needs its AI model." />}
      <Toggle
        label="Enhance voice"
        description="Studio EQ and compression"
        disabled={clips.length === 0}
        checked={all('enhanceVoice')}
        onChange={(on) => edit('Enhance voice', (d) => setAudio(d, ids, { enhanceVoice: on }))}
      />
      <Toggle
        label="Reduce noise"
        description="Removes hum, wind and room noise"
        disabled={clips.length === 0}
        checked={all('denoise')}
        onChange={(on) => edit('Reduce noise', (d) => setAudio(d, ids, { denoise: on }))}
      />
    </div>
  )
}

function BeatSyncTool() {
  const music = useEditorShallow((s) => (s.project ? musicClips(s.project) : []))
  const [chosen, setChosen] = useState<string | null>(null)
  const [cut, setCut] = useState<BeatCut>('beat')
  const clipId = chosen && music.some((m) => m.id === chosen) ? chosen : music[0]?.id
  if (music.length === 0)
    return (
      <>
        <Hint>Add a music track first.</Hint>
        <Button
          block
          icon={<Music size={18} strokeWidth={1.75} />}
          onClick={() => editorStore.getState().setActivePanel(ROOT_PANEL.audio)}
        >
          Add music
        </Button>
      </>
    )
  return (
    <>
      {music.length > 1 && (
        <Chips
          label="Music clip"
          options={music.map((m, i) => ({ value: m.id, label: m.name ?? `Track ${i + 1}` }))}
          value={clipId}
          onChange={setChosen}
        />
      )}
      <SegmentedControl label="Cut on" options={CUTS} value={cut} onChange={setCut} />
      <Action
        task="beats"
        icon={<Music size={18} strokeWidth={1.75} />}
        disabled={!clipId}
        onClick={() => clipId && startBeatSync({ musicClipId: clipId, cut })}
      >
        Sync to beat
      </Action>
    </>
  )
}

function ToolBody({ id }: { id: MagicToolId }) {
  const packs = usePacksData()
  const llm = useLlmInstalled()
  const cleanVoiceModel = useCleanVoiceInstalled()
  const language = useEditor((s) => spokenLanguage(s.project))
  const landscape = useEditor((s) => (s.project ? landscapeClips(s.project, s.assets).length : 0))
  const hasCaptions = useEditor((s) => (s.project?.captions?.words.length ?? 0) > 0)
  const [pace, setPace] = useState<Pace>('tight')
  const [tracking, setTracking] = useState<Tracking>('balanced')
  const [target, setTarget] = useState('30')
  const [chapters, setChapters] = useState(true)
  const captionStyle = () => {
    const c = captionStyleFor(packs)
    return { style: c.style, language, ...(c.ref ? { styleRef: c.ref } : {}) }
  }
  switch (id) {
    case 'captions':
      return (
        <Action
          task="captions"
          icon={<Captions size={18} strokeWidth={1.75} />}
          onClick={() => startCaptions(captionStyle())}
        >
          Generate captions
        </Action>
      )
    case 'silence':
      return (
        <>
          <SegmentedControl label="Pace" options={PACES} value={pace} onChange={setPace} />
          <Action
            task="silence"
            icon={<AudioWaveform size={18} strokeWidth={1.75} />}
            onClick={() =>
              startSilence({ minSilence: PACES.find((p) => p.value === pace)!.minSilence })
            }
          >
            Find silences
          </Action>
        </>
      )
    case 'fillers':
      return (
        <Action
          task="fillers"
          icon={<MessageSquareX size={18} strokeWidth={1.75} />}
          onClick={() => startFillers(language)}
        >
          Find filler words
        </Action>
      )
    case 'copy':
      return (
        <>
          {llm === false && <NeedsModel />}
          <Action
            task="copy"
            icon={<PenLine size={18} strokeWidth={1.75} />}
            disabled={llm !== true}
            onClick={() => startCopywriter()}
          >
            Write hook & caption
          </Action>
          <CopyResult />
        </>
      )
    case 'highlights':
      return (
        <>
          <SegmentedControl
            label="Reel length"
            options={TARGET_OPTIONS}
            value={target}
            onChange={setTarget}
          />
          <Action
            task="highlights"
            icon={<Crosshair size={18} strokeWidth={1.75} />}
            onClick={() => startBestMoments(Number(target))}
          >
            Find best moments
          </Action>
        </>
      )
    case 'beats':
      return <BeatSyncTool />
    case 'reframe':
      return (
        <>
          {landscape > 0 ? (
            <SegmentedControl
              label="Camera"
              options={TRACKING}
              value={tracking}
              onChange={setTracking}
            />
          ) : (
            <Hint>No landscape (16:9) clips to reframe.</Hint>
          )}
          <Action
            task="reframe"
            icon={<ScanFace size={18} strokeWidth={1.75} />}
            disabled={landscape === 0}
            onClick={() =>
              startReframe(
                undefined,
                undefined,
                TRACKING.find((t) => t.value === tracking)!.strength,
              )
            }
          >
            Reframe to 9:16
          </Action>
        </>
      )
    case 'scenes':
      return (
        <Action
          task="scenes"
          icon={<ScissorsLineDashed size={18} strokeWidth={1.75} />}
          onClick={() => startScenes()}
        >
          Split scenes
        </Action>
      )
    case 'emphasis':
      return (
        <>
          {llm === false && <NeedsModel />}
          {!hasCaptions && <Hint>Generate captions first.</Hint>}
          <Toggle
            label="Add chapters"
            description="Topic markers on the timeline"
            checked={chapters}
            onChange={setChapters}
          />
          <Action
            task="emphasis"
            icon={<Highlighter size={18} strokeWidth={1.75} />}
            disabled={llm !== true || !hasCaptions}
            onClick={() => startImproveCaptions({ chapters })}
          >
            Improve captions
          </Action>
        </>
      )
    case 'voice':
      return <VoiceTool />
    case 'magic':
      return (
        <Action
          task="magic"
          icon={<ListChecks size={18} strokeWidth={1.75} />}
          onClick={() =>
            startMagic({
              ...captionStyle(),
              ...(llm ? { highlights: { targetSeconds: 60 } } : {}),
              ...(cleanVoiceModel ? { cleanVoice: true } : {}),
            })
          }
        >
          Run quick clean
        </Action>
      )
    case 'zoom':
      return <ZoomTool />
    case 'translate':
      return <TranslateTool />
    case 'shorts':
      return <ShortsTool />
    case 'removebg':
    case 'transcript':
      return null
  }
  return null
}

function ToolView({ id, onBack }: { id: MagicToolId; onBack: () => void }) {
  const tool = toolById(id)
  return (
    <section aria-label={tool.label} className="panels-enter flex flex-col gap-4">
      <header className="-ml-2 flex items-center gap-1">
        <button
          type="button"
          aria-label="Back to AI tools"
          onClick={onBack}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg"
        >
          <ChevronLeft size={22} strokeWidth={1.75} />
        </button>
        <span className="grid size-6 shrink-0 place-items-center text-muted" aria-hidden>
          {tool.icon}
        </span>
        <div className="ml-2 flex min-w-0 flex-col">
          <h3 className="text-headline">{tool.label}</h3>
          <p className="text-small text-muted">
            {tool.blurb} · <span className="tabular-nums">{tool.eta}</span>
          </p>
        </div>
      </header>
      <ToolBody id={id} />
    </section>
  )
}

/* ------------------------------------------------------------------ the list */

function RowStatus({ task }: { task: AiTaskId }) {
  const t = useAiTask(task)
  if (!t) return null
  if (t.status === 'running')
    return (
      <ProgressRing
        value={t.progress}
        size={18}
        stroke={2.5}
        label={`${t.label} running`}
        className="text-fg"
      />
    )
  return (
    <span className={cn('text-small', t.status === 'review' ? 'text-accent' : 'text-danger')}>
      {t.status === 'review' ? 'Ready to review' : 'Failed'}
    </span>
  )
}

function ToolRow({ tool, onOpen }: { tool: ToolDef; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-label={tool.label}
        onClick={() => {
          haptic(5)
          onOpen()
        }}
        className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors duration-100 hover:bg-surface-2"
      >
        <span className="grid size-6 shrink-0 place-items-center text-muted" aria-hidden>
          {tool.icon}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium">{tool.label}</span>
          <span className="truncate text-small text-muted">{tool.blurb}</span>
        </span>
        {tool.task && <RowStatus task={tool.task} />}
        <span className="shrink-0 text-small text-muted tabular-nums">{tool.eta}</span>
        <ChevronRight size={16} className="shrink-0 text-subtle" aria-hidden />
      </button>
    </li>
  )
}

/** Selects the main clip under the playhead and opens its Background panel. */
const openRemoveBackground = () => {
  const s = editorStore.getState()
  if (!s.project) return
  const clip = mainClipAt(s.project, s.playhead) ?? mainMediaClips(s.project)[0]
  if (!clip) {
    toast('Add a video or photo first')
    return
  }
  s.select([clip.id])
  s.setActivePanel(CLIP_PANEL.background)
}

export function AiPanel() {
  const [view, setView] = useState<MagicToolId | null>(takePendingAiTool)
  const [more, setMore] = useState(false)
  const llm = useLlmInstalled()
  const open = (id: MagicToolId) => {
    if (id === 'removebg') openRemoveBackground()
    else if (id === 'transcript') editorStore.getState().setActivePanel(ROOT_PANEL.transcript)
    else setView(id)
  }
  const shown = more ? TOOLS : TOOLS.slice(0, FIRST)
  return (
    <PanelBody>
      <TaskStrip />
      {view ? (
        <ToolView key={view} id={view} onBack={() => setView(null)} />
      ) : (
        <>
          <AskBar
            onRoute={(id) => {
              if (id === 'autoedit') {
                document
                  .querySelector<HTMLElement>(
                    'section[aria-label="Auto edit"] [data-autoedit-start]',
                  )
                  ?.focus()
                return
              }
              if (TOOLS.findIndex((t) => t.id === id) >= FIRST) setMore(true)
              open(id)
            }}
          />
          <AutoEditHero />
          <section aria-label="AI tools" className="flex flex-col gap-1">
            <h3 className="text-overline text-muted">Tools</h3>
            <ul className="-mx-2 flex flex-col">
              {shown.map((t) => (
                <ToolRow key={t.id} tool={t} onOpen={() => open(t.id)} />
              ))}
            </ul>
            <button
              type="button"
              aria-expanded={more}
              onClick={() => setMore(!more)}
              className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-small font-medium text-muted hover:text-fg"
            >
              {more ? 'Fewer tools' : 'More tools'}
              <ChevronDown
                size={16}
                className={cn('transition-transform duration-150', more && 'rotate-180')}
              />
            </button>
            {llm === false && (
              <NeedsModel text="Hook & caption and Highlight key words need the local AI model." />
            )}
          </section>
        </>
      )}
    </PanelBody>
  )
}
