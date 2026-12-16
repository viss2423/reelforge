/**
 * How long the reel should be: 5, 10 or 15 seconds in one tap, or any length typed in (with
 * the longer usual ones as shortcuts). Every place that asks for a length uses this.
 */
import { useId, useState } from 'react'
import { cn } from '@/lib/cn.ts'
import { LONG_TARGETS, TARGETS } from '@/editor/panels/ai/autoedit/flow.ts'
import { SegmentedControl } from './SegmentedControl.tsx'

export const MIN_SECONDS = 1
export const MAX_SECONDS = 180

const isQuick = (n: number) => (TARGETS as readonly number[]).includes(n)

/** The seconds in "7", "7.5", "7,5 s" or "1:30"; undefined when it is not a usable length. */
export const parseSeconds = (text: string): number | undefined => {
  const t = text.trim().toLowerCase().replace(',', '.')
  const clock = /^(\d{1,2}):([0-5]?\d)$/.exec(t)
  const plain = /^(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?$/.exec(t)
  const n = clock ? Number(clock[1]) * 60 + Number(clock[2]) : plain ? Number(plain[1]) : NaN
  if (!Number.isFinite(n) || n < MIN_SECONDS || n > MAX_SECONDS) return undefined
  return Math.round(n * 10) / 10
}

export function LengthPicker({
  value,
  onChange,
  label = 'Length',
}: {
  value: number
  onChange: (seconds: number) => void
  label?: string
}) {
  const [custom, setCustom] = useState(!isQuick(value))
  const [draft, setDraft] = useState(String(value))
  const id = useId()
  const bad = custom && parseSeconds(draft) === undefined
  const pick = (n: number) => {
    setDraft(String(n))
    onChange(n)
  }
  return (
    <div className="flex flex-col gap-2" data-testid="length-picker">
      <SegmentedControl
        label={label}
        options={[
          ...TARGETS.map((t) => ({ value: String(t), label: `${t} s` })),
          { value: 'custom', label: 'Custom' },
        ]}
        value={custom ? 'custom' : String(value)}
        onChange={(v) => {
          if (v === 'custom') {
            setDraft(String(value))
            setCustom(true)
            return
          }
          setCustom(false)
          pick(Number(v))
        }}
      />
      {custom && (
        <div className="flex items-center gap-2">
          <label
            htmlFor={id}
            className={cn(
              'flex h-11 min-w-0 flex-1 items-center gap-1 rounded-full bg-surface-2 px-4 focus-within:ring-2 focus-within:ring-accent-line',
              bad && 'ring-2 ring-danger/60',
            )}
          >
            <input
              id={id}
              inputMode="decimal"
              value={draft}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setDraft(e.target.value)
                const n = parseSeconds(e.target.value)
                if (n !== undefined) onChange(n)
              }}
              aria-label="Seconds"
              aria-invalid={bad || undefined}
              data-testid="length-custom"
              className="w-full min-w-0 bg-transparent font-medium tabular-nums outline-none"
            />
            <span className="text-small text-muted">sec</span>
          </label>
          {LONG_TARGETS.map((t) => (
            <button
              key={t}
              type="button"
              aria-label={`${t} s`}
              aria-pressed={!bad && value === t}
              onClick={() => pick(t)}
              className={cn(
                'h-11 min-w-11 shrink-0 rounded-full px-2 text-small font-medium tabular-nums transition-colors duration-100',
                !bad && value === t
                  ? 'bg-accent text-accent-fg'
                  : 'bg-surface-2 text-muted hover:text-fg',
              )}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {bad && (
        <p className="text-xs text-danger" role="alert">
          Type a length from {MIN_SECONDS} to {MAX_SECONDS} seconds.
        </p>
      )}
    </div>
  )
}
