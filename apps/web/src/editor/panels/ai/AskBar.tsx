/**
 * "Ask to edit": type what you want ("make it 15 s", "remove silences", "zoom on key
 * words"); the local model (or, without one, keyword matching on the device) turns it into a
 * few editor steps, which are listed for review and applied as one undo step.
 */
import { ArrowUp, Check, MessagesSquare, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { usePacksData } from '../hooks.ts'
import { parseChatRequest, parseEditRequest } from '@reelforge/core'
import { editorStore } from '@/state/editorStore.ts'
import { ROOT_PANEL } from '../panelIds.ts'
import { useLlmInstalled } from './AiAssistant.tsx'
import { routeAsk, type MagicToolId } from './ask.ts'
import { startAsk } from './protools.ts'
import { openReelChat, sendChat } from '../../chat/chat.ts'
import { aiTasks, useAiTask } from './tasks.ts'

export const ASK_SUGGESTIONS = [
  'Make it 15 s',
  'Add captions',
  'Cut the pauses',
  'Zoom on key words',
  'Make the hook punchier',
] as const

/** The plan waiting for review (or the reason it failed). */
function AskPlan() {
  const t = useAiTask('assist')
  if (!t || t.status === 'running') return null
  if (t.status === 'error')
    return (
      <p
        className="rounded-lg bg-danger/10 px-3 py-2 text-small text-danger"
        data-testid="ask-error"
      >
        {t.error}
      </p>
    )
  const steps = t.review?.detail?.split('\n') ?? []
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3"
      data-testid="ask-plan"
    >
      <span className="text-small font-semibold text-fg">This will:</span>
      <ol className="flex flex-col gap-1 text-small text-fg">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="primary"
          icon={<Check size={16} />}
          onClick={() => aiTasks.apply('assist')}
          data-testid="ask-apply"
        >
          Apply
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<X size={16} />}
          onClick={() => aiTasks.dismiss('assist')}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

export function AskBar({ onRoute }: { onRoute: (id: MagicToolId | 'autoedit') => void }) {
  const [q, setQ] = useState('')
  const llm = useLlmInstalled()
  const packs = usePacksData()
  const running = useAiTask('assist')?.status === 'running'
  const ask = (request: string) => {
    const text = request.trim()
    if (!text) return
    // Requests for tools that are not editing steps (reframe, background, music…) open the tool.
    if (!parseEditRequest(text).length) {
      // Asks the reel chat does ("add text … at the end", "brighter", "move the title"): the
      // chat does them, one undo per turn, and keeps the conversation.
      if (parseChatRequest(text).length) {
        setQ('')
        openReelChat()
        void sendChat(text, { llm: llm === true, ...(packs ? { packs } : {}) })
        return
      }
      const r = routeAsk(text)
      if (r.kind !== 'unknown') {
        setQ('')
        if (r.kind === 'music') editorStore.getState().setActivePanel(ROOT_PANEL.audio)
        else onRoute(r.kind === 'autoedit' ? 'autoedit' : r.id)
        return
      }
    }
    startAsk({ request: text, llm: llm === true, ...(packs ? { packs } : {}) })
    setQ('')
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    ask(q)
  }
  return (
    <section aria-label="Ask to edit" className="flex flex-col gap-2" data-testid="ask-bar">
      <form
        onSubmit={submit}
        className="flex h-11 items-center gap-2 rounded-xl border border-line-strong bg-surface-2 pr-1 pl-3 focus-within:border-accent"
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Ask to edit, e.g. “make it 15 s”"
          aria-label="Ask to edit"
          data-testid="ask-input"
          enterKeyHint="go"
          maxLength={300}
          className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-subtle"
        />
        <IconButton
          size="sm"
          label="Open reel chat"
          icon={<MessagesSquare size={18} />}
          onClick={() => openReelChat(q)}
          data-testid="ask-open-chat"
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          aria-label="Ask"
          loading={running}
          disabled={q.trim() === ''}
          icon={<ArrowUp size={18} />}
          data-testid="ask-submit"
        />
      </form>
      <div className="flex gap-1.5 overflow-x-auto pb-0.5" aria-label="Suggestions">
        {ASK_SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => ask(s)}
            className="h-8 shrink-0 rounded-md border border-line px-2.5 text-small text-muted transition-colors duration-100 hover:bg-surface-2 hover:text-fg"
          >
            {s}
          </button>
        ))}
      </div>
      {llm === false && (
        <p className="text-small text-muted">
          Without the local AI model, requests are matched by keywords on this device.
        </p>
      )}
      <AskPlan />
    </section>
  )
}
