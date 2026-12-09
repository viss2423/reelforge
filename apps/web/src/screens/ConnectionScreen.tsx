import { CircleCheck, CircleMinus, CircleX, Copy, RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { browserCheckEnv } from '@/app/connectionEnv.ts'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import {
  formatReport,
  runConnectionCheck,
  type CheckReport,
  type CheckResult,
  type CheckStatus,
} from '@/lib/connectionCheck.ts'
import { AppFrame } from './AppFrame.tsx'
import { Card } from './settings/kit.tsx'

const ICON: Record<CheckStatus, typeof CircleCheck> = {
  ok: CircleCheck,
  warn: TriangleAlert,
  fail: CircleX,
  skip: CircleMinus,
}
const TONE: Record<CheckStatus, string> = {
  ok: 'text-success',
  warn: 'text-warning',
  fail: 'text-danger',
  skip: 'text-subtle',
}
const STATUS_TEXT: Record<CheckStatus, string> = {
  ok: 'OK',
  warn: 'Needs attention',
  fail: 'Problem',
  skip: 'Not checked',
}

/** Copies text; falls back to a hidden textarea where the async clipboard is unavailable (http). */
const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the legacy path
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    // oxlint-disable-next-line typescript/no-deprecated -- the only copy path without https
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
  }
}

/**
 * Connection check: runs every test of lib/connectionCheck.ts against the host this app
 * points to and shows each result with the exact fix. Reachable without pairing (`/connection`),
 * from Settings, and offered automatically when requests keep failing.
 */
export function ConnectionScreen() {
  const [results, setResults] = useState<CheckResult[]>([])
  const [report, setReport] = useState<CheckReport | null>(null)
  const [running, setRunning] = useState(true)
  // Bumped by "Run again"; each value is one run of the check.
  const [runKey, setRunKey] = useState(0)

  useEffect(() => {
    const ctrl = new AbortController()
    const go = async () => {
      try {
        const done = await runConnectionCheck(browserCheckEnv(), {
          speed: true,
          onUpdate: (r) => {
            if (!ctrl.signal.aborted) setResults(r)
          },
        })
        if (!ctrl.signal.aborted) setReport(done)
      } finally {
        if (!ctrl.signal.aborted) setRunning(false)
      }
    }
    void go()
    return () => ctrl.abort()
  }, [runKey])

  const run = () => {
    setResults([])
    setReport(null)
    setRunning(true)
    setRunKey((k) => k + 1)
  }

  const problems = results.filter((r) => r.status === 'fail').length
  const warnings = results.filter((r) => r.status === 'warn').length
  const headline = running
    ? 'Checking the connection to your computer...'
    : problems
      ? `${problems} problem${problems > 1 ? 's' : ''} found`
      : warnings
        ? `Works, with ${warnings} thing${warnings > 1 ? 's' : ''} to improve`
        : 'Everything works'

  const copy = async () => {
    if (!report) return
    if (await copyText(formatReport(report))) toast.success('Report copied')
    else toast.error("Couldn't copy", 'Open "Show report" and copy the text from there.')
  }

  return (
    <AppFrame title="Connection check">
      <div className="mx-auto mt-2 flex max-w-2xl flex-col gap-4 pb-8">
        <div className="flex flex-col gap-3">
          <p
            className={cn(
              'text-headline',
              !running && (problems ? 'text-danger' : warnings ? 'text-warning' : 'text-success'),
            )}
            role="status"
            data-testid="check-headline"
          >
            {headline}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              pill
              variant="secondary"
              icon={<RefreshCw size={15} />}
              loading={running}
              onClick={run}
            >
              Run again
            </Button>
            <Button
              size="sm"
              pill
              variant="secondary"
              icon={<Copy size={15} />}
              disabled={!report}
              onClick={() => void copy()}
            >
              Copy report
            </Button>
          </div>
        </div>

        <Card>
          {results.map((r) => (
            <ResultRow key={r.id} result={r} />
          ))}
          {running && (
            <div className="flex min-h-12 items-center px-4 text-small text-muted">Testing...</div>
          )}
        </Card>

        {report && (
          <details className="rounded-card bg-surface text-small shadow-card">
            <summary className="flex min-h-12 cursor-pointer items-center px-4 font-medium">
              Show report
            </summary>
            <textarea
              readOnly
              aria-label="Connection report"
              value={formatReport(report)}
              className="block h-64 w-full resize-y bg-surface-2 p-4 font-mono text-xs text-fg"
            />
          </details>
        )}

        <p className="text-small text-muted">
          Copy the report and send it to whoever helps you with ReelForge. It contains this device's
          browser, the app address and the results above; no videos or projects.{' '}
          <Link to="/" className="text-accent-text underline">
            Back to the app
          </Link>
        </p>
      </div>
    </AppFrame>
  )
}

function ResultRow({ result: r }: { result: CheckResult }) {
  const Icon = ICON[r.status]
  const showFix = r.fix && (r.status === 'fail' || r.status === 'warn')
  return (
    <div className="flex gap-3 px-4 py-3.5" data-testid={`check-${r.id}`} data-status={r.status}>
      <Icon size={20} className={cn('mt-0.5 shrink-0', TONE[r.status])} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {r.title}
          <span className="sr-only"> ({STATUS_TEXT[r.status]})</span>
        </p>
        <p className="text-small break-words text-muted">{r.summary}</p>
        {showFix && r.fix && (
          <div className="mt-3 rounded-xl bg-surface-2 p-3.5 text-small">
            <p className="mb-1 font-medium">How to fix</p>
            <ol className="flex list-decimal flex-col gap-1 pl-5">
              {r.fix.steps.map((s) => (
                <li key={s} className="break-words">
                  {s}
                </li>
              ))}
            </ol>
            {r.fix.link && (
              <a
                href={r.fix.link.href}
                className="mt-2 inline-flex min-h-11 items-center font-medium text-accent-text underline"
                {...(r.fix.link.href.startsWith('/')
                  ? {}
                  : { target: '_blank', rel: 'noreferrer' })}
              >
                {r.fix.link.label}
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
