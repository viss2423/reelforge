/**
 * Reel chat panel: talk to the editor about the reel ("more cinematic", "brighter", "put the
 * best shot first"). Each answer lists what changed with an Undo for that turn; the preview
 * updates as soon as the edit lands. A bottom sheet on phones, the side column on desktop
 * (the panel registry decides).
 */
import { CHAT_SUGGESTIONS, type ChatMessage } from '@reelforge/core'
import { ArrowUp, Check, RotateCcw, Square } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { cn } from '@/lib/cn.ts'
import { useEditor } from '@/state/selectors.ts'
import { useLlmInstalled } from '../panels/ai/AiAssistant.tsx'
import { usePacksData } from '../panels/hooks.ts'
import { cancelChat, loadChat, pendingChatText, sendChat, undoTurn, useChat } from './chat.ts'

function Turn({ m }: { m: ChatMessage }) {
  if (m.role === 'user')
    return (
      <li className="flex justify-end" data-testid="chat-user">
        <p className="max-w-[85%] rounded-xl rounded-br-sm bg-accent px-3 py-2 text-small text-accent-fg">
          {m.text}
        </p>
      </li>
    )
  const canUndo = !!m.undo?.length && !m.undone
  return (
    <li
      className="flex max-w-[92%] flex-col gap-1.5 rounded-xl rounded-bl-sm bg-surface-2 px-3 py-2"
      data-testid="chat-reply"
      data-error={m.error ? 'true' : undefined}
      data-undone={m.undone ? 'true' : undefined}
    >
      <p
        className={cn('text-small', m.error ? 'text-muted' : 'text-fg', m.undone && 'line-through')}
      >
        {m.text}
      </p>
      {m.changes && m.changes.length > 0 && (
        <ul
          className={cn('flex flex-col gap-0.5 text-xs text-muted', m.undone && 'opacity-60')}
          aria-label="What changed"
          data-testid="chat-changes"
        >
          {m.changes.map((c) => (
            <li key={c} className="flex items-start gap-1.5">
              <Check size={12} aria-hidden className="mt-0.5 shrink-0 text-accent" />
              <span>{c}</span>
            </li>
          ))}
        </ul>
      )}
      {canUndo ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          icon={<RotateCcw size={14} />}
          onClick={() => undoTurn(m.id)}
          data-testid="chat-undo"
        >
          Undo
        </Button>
      ) : m.undone ? (
        <span className="text-xs text-subtle" data-testid="chat-undone">
          Undone
        </span>
      ) : null}
    </li>
  )
}

function Busy() {
  const busy = useChat((s) => s.busy)
  if (!busy) return null
  return (
    <li
      className="flex items-center gap-2 rounded-xl bg-surface-2 py-1.5 pr-1 pl-3"
      data-testid="chat-busy"
    >
      <span className="min-w-0 flex-1 truncate text-small text-muted" role="status">
        {busy.message}…
      </span>
      <IconButton size="sm" label="Stop" icon={<Square size={14} />} onClick={cancelChat} />
    </li>
  )
}

export function ReelChat() {
  const projectId = useEditor((s) => s.project?.id)
  const messages = useChat((s) => (s.projectId === projectId ? s.messages : []))
  const status = useChat((s) => s.status)
  const busy = useChat((s) => !!s.busy)
  const llm = useLlmInstalled()
  const packs = usePacksData()
  const [q, setQ] = useState(() => {
    const text = pendingChatText.value
    pendingChatText.value = ''
    return text
  })
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (projectId) void loadChat(projectId)
  }, [projectId])
  // Keep the newest message in view.
  useLayoutEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, busy])

  const send = (text: string) => {
    if (!text.trim() || busy) return
    setQ('')
    void sendChat(text, { llm: llm === true, ...(packs ? { packs } : {}) })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    send(q)
  }

  return (
    <section
      aria-label="Reel chat"
      className="flex h-[min(70dvh,640px)] min-h-72 flex-col lg:h-full"
      data-testid="reel-chat"
    >
      <ul
        ref={list}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3"
        aria-live="polite"
      >
        {messages.length === 0 && status !== 'loading' && (
          <li className="py-2 text-small text-muted">
            Tell me what to change: the look, the pace, the music, a clip. Every change can be
            undone.
          </li>
        )}
        {messages.map((m) => (
          <Turn key={m.id} m={m} />
        ))}
        <Busy />
      </ul>
      <div className="flex flex-col gap-2 border-t border-line px-4 pt-2 pb-3">
        <div
          className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4"
          aria-label="Suggestions"
        >
          {CHAT_SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => send(s)}
              className="h-8 shrink-0 rounded-md border border-line px-2.5 text-small text-muted transition-colors duration-100 hover:bg-surface-2 hover:text-fg disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
        <form
          onSubmit={submit}
          className="flex h-11 items-center gap-2 rounded-xl border border-line-strong bg-surface-2 pr-1 pl-3 focus-within:border-accent"
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="e.g. “make it more cinematic”"
            aria-label="Message"
            data-testid="chat-input"
            enterKeyHint="send"
            maxLength={300}
            className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-subtle"
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            aria-label="Send"
            loading={busy}
            disabled={q.trim() === ''}
            icon={<ArrowUp size={18} />}
            data-testid="chat-send"
          />
        </form>
      </div>
    </section>
  )
}
