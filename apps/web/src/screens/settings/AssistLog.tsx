/**
 * Settings → Advanced → AI assistant: the host's learning log, the chat and Ask-to-edit
 * requests the AI could not do (not understood, or undone right after they ran). Stays on
 * the computer; Clear empties it. Semantic tokens only, like the other Settings cards.
 */
import { ApiError } from '@/api/index.ts'
import { useAssistLog, useClearAssistLog } from '@/api/queries.ts'
import type { AssistLogEntry } from '@/api/schemas.ts'
import { Button } from '@/components/Button.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { toast } from '@/components/Toast.tsx'
import { formatRelative } from '@/lib/format.ts'
import { SectionTitle } from '../AppFrame.tsx'
import { Card } from './kit.tsx'

/** Entries shown (the host keeps up to 500). */
const SHOWN = 50

const outcomeLabel = (e: AssistLogEntry): string =>
  e.outcome === 'undone'
    ? `Undone${e.intents.length ? ` (${e.intents.join(', ')})` : ''}`
    : 'Not understood'

const detail = (e: AssistLogEntry): string =>
  [
    e.surface === 'ask' ? 'Ask to edit' : 'Chat',
    outcomeLabel(e),
    e.ranker === 'llm' ? 'AI model' : 'keywords',
    formatRelative(e.at),
  ].join(' · ')

export function AssistLog() {
  const log = useAssistLog()
  const clear = useClearAssistLog()
  const entries = log.data?.entries ?? []
  // An older host without the endpoint: say so quietly instead of an error.
  const missing = log.error instanceof ApiError && log.error.status === 404
  return (
    <>
      <SectionTitle
        action={
          entries.length ? (
            <Button
              size="sm"
              variant="ghost"
              loading={clear.isPending}
              onClick={() =>
                clear.mutate(undefined, {
                  onSuccess: () => toast.success('Cleared'),
                  onError: (e) => toast.error('Could not clear', e.message),
                })
              }
            >
              Clear
            </Button>
          ) : undefined
        }
      >
        Requests the AI couldn’t do
      </SectionTitle>
      <Card>
        {log.isPending ? (
          <div className="p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : missing ? (
          <p className="p-4 text-small text-muted">Update the computer to keep this list.</p>
        ) : log.isError ? (
          <p className="p-4 text-small text-danger">{log.error.message}</p>
        ) : !entries.length ? (
          <p className="p-4 text-small text-muted">
            Nothing yet. Chat and Ask-to-edit requests that weren’t understood, or that you undid
            right away, show up here so the assistant can be improved. They stay on your computer.
          </p>
        ) : (
          <ul data-testid="assist-log" className="flex flex-col divide-y divide-line">
            {entries.slice(0, SHOWN).map((e) => (
              <li key={`${e.at}-${e.request}`} className="px-4 py-2.5">
                <p className="break-words">“{e.request}”</p>
                <p className="text-small text-muted">{detail(e)}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}
