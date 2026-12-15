/**
 * Edit by transcript: the reel's speech as text. Select words (tap one, then tap another to
 * extend) and delete them to ripple-cut that part of the video; fillers ("um", "uh", a
 * set-off "like") and long pauses are highlighted and can be removed all at once. Every
 * action is one undo step; captions follow the cuts.
 *
 * Performance: chips render once per captions change; following the playhead moves a
 * `data-active` attribute without re-rendering React (as in the caption editor).
 */
import {
  fillerCutRanges,
  longPauses,
  pauseCutRanges,
  removeTimelineRanges,
  spokenLanguage,
  transcriptFillers,
  wordsCutRange,
  type Range,
  type Word,
} from '@reelforge/core'
import { Captions, Eraser, Scissors, Timer, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { startCaptions, captionStyleFor } from '../ai/launch.ts'
import { useAiTask } from '../ai/tasks.ts'
import { usePacksData } from '../hooks.ts'
import { edit } from '../model/commands.ts'
import { wordIndexAt } from '../model/transcript.ts'
import { Hint, PanelBody } from '../ui.tsx'

const EMPTY: readonly Word[] = []
const seconds = (us: number) => `${(us / 1_000_000).toFixed(1)} s`

/** Ripple-cuts `ranges` as one undo step and says what it removed. */
const cut = (label: string, ranges: readonly Range[], what: string): void => {
  if (!ranges.length) return
  const removed = edit(label, (d) => removeTimelineRanges(d, ranges))
  if (removed === undefined) return
  toast(removed > 0 ? `${what} (−${seconds(removed)})` : 'Nothing to cut on the main track', {
    tone: removed > 0 ? 'success' : 'info',
    ...(removed > 0
      ? { action: { label: 'Undo', onClick: () => editorStore.getState().undo() } }
      : {}),
  })
}

export function TranscriptPanel() {
  const words = useEditor((s) => s.project?.captions?.words ?? EMPTY)
  const language = useEditor((s) => spokenLanguage(s.project))
  const packs = usePacksData()
  const captioning = useAiTask('captions')?.status === 'running'
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const fillers = useMemo(() => transcriptFillers(words), [words])
  const pauses = useMemo(() => longPauses(words), [words])
  const pauseAfter = useMemo(() => new Map(pauses.map((p) => [p.after, p])), [pauses])
  const fillerCount = fillers.filter(Boolean).length

  // A selection that no longer fits the words (after an edit) is dropped.
  const range = sel && sel.b < words.length ? sel : null

  useEffect(() => {
    const cur: { el: Element | null; index: number } = { el: null, index: -2 }
    const sync = (t: number) => {
      const i = wordIndexAt(words, t)
      if (i === cur.index) return
      cur.index = i
      cur.el?.removeAttribute('data-active')
      cur.el = i >= 0 ? (listRef.current?.querySelector(`[data-i="${i}"]`) ?? null) : null
      cur.el?.setAttribute('data-active', '')
    }
    sync(editorStore.getState().playhead)
    return editorStore.subscribe((s, prev) => {
      if (s.playhead !== prev.playhead) sync(s.playhead)
    })
  }, [words])

  if (!words.length)
    return (
      <PanelBody>
        <Hint>Transcribe the speech to edit the video by its words.</Hint>
        <Button
          variant="primary"
          icon={<Captions size={18} />}
          loading={captioning}
          onClick={() => {
            const c = captionStyleFor(packs)
            startCaptions({ style: c.style, language, ...(c.ref ? { styleRef: c.ref } : {}) })
          }}
          data-testid="transcript-transcribe"
        >
          Transcribe
        </Button>
      </PanelBody>
    )

  const tap = (i: number) => {
    editorStore.getState().setPlayhead(words[i]!.start)
    if (range && range.a === range.b && range.a !== i)
      setSel({ a: Math.min(range.a, i), b: Math.max(range.a, i) })
    else setSel({ a: i, b: i })
  }
  const selRange = range ? wordsCutRange(words, range.a, range.b) : null
  const count = range ? range.b - range.a + 1 : 0

  return (
    <PanelBody>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={<Eraser size={16} />}
          disabled={fillerCount === 0}
          onClick={() => {
            setSel(null)
            cut('Remove filler words', fillerCutRanges(words), `Removed ${fillerCount} fillers`)
          }}
          data-testid="transcript-remove-fillers"
        >
          {`Remove all fillers (${fillerCount})`}
        </Button>
        <Button
          size="sm"
          icon={<Timer size={16} />}
          disabled={pauses.length === 0}
          onClick={() => {
            setSel(null)
            cut('Shorten pauses', pauseCutRanges(words), `Shortened ${pauses.length} pauses`)
          }}
          data-testid="transcript-remove-pauses"
        >
          {`Shorten long pauses (${pauses.length})`}
        </Button>
      </div>

      {range && selRange && (
        <div
          className="flex items-center gap-2 rounded-xl bg-surface-2 p-2"
          data-testid="transcript-selection"
        >
          <span className="min-w-0 flex-1 truncate pl-1 text-small text-fg">
            {`${count} ${count === 1 ? 'word' : 'words'} · ${seconds(selRange.end - selRange.start)}`}
          </span>
          <Button
            size="sm"
            variant="danger"
            icon={<Scissors size={16} />}
            onClick={() => {
              setSel(null)
              cut('Delete words', [selRange], `Cut ${count} ${count === 1 ? 'word' : 'words'}`)
            }}
            data-testid="transcript-delete"
          >
            Delete
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<X size={16} />}
            aria-label="Clear selection"
            onClick={() => setSel(null)}
          />
        </div>
      )}

      <p className="text-small text-muted">
        Tap a word, then tap another to select a stretch. Fillers are struck through; long pauses
        show their length.
      </p>
      <div
        ref={listRef}
        aria-label="Transcript"
        data-testid="transcript"
        className="flex max-h-[45vh] flex-wrap content-start gap-x-0.5 gap-y-1 overflow-y-auto leading-7"
      >
        {words.map((w, i) => {
          const pause = pauseAfter.get(i)
          const selected = range !== null && i >= range.a && i <= range.b
          return (
            <span key={i} className="contents">
              <button
                type="button"
                data-i={i}
                data-testid="transcript-word"
                data-filler={fillers[i] ? '' : undefined}
                aria-pressed={selected}
                onClick={() => tap(i)}
                className={cn(
                  'rounded px-1 text-fg data-[active]:underline data-[active]:decoration-accent data-[active]:decoration-2 data-[active]:underline-offset-4',
                  selected ? 'bg-accent text-accent-fg' : 'hover:bg-surface-2',
                  fillers[i] && !selected && 'bg-danger/15 text-muted line-through',
                )}
              >
                {w.text}
              </button>
              {pause && (
                <button
                  type="button"
                  data-testid="transcript-pause"
                  aria-label={`Pause of ${seconds(pause.end - pause.start)}`}
                  onClick={() => editorStore.getState().setPlayhead(pause.start)}
                  className="rounded bg-surface-3 px-1.5 text-small text-muted tabular-nums"
                >
                  {seconds(pause.end - pause.start)}
                </button>
              )}
            </span>
          )
        })}
      </div>
    </PanelBody>
  )
}
