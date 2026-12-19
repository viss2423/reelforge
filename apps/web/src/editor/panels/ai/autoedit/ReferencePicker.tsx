import type { Asset } from '@reelforge/core'
import { useAssets } from '@/api/queries.ts'
import { useEffect, useRef, useState } from 'react'
import { Scissors, X } from 'lucide-react'
import { api, events } from '@/api/index.ts'
import { Uploader } from '@/api/uploader.ts'
import { sleep } from '@/lib/backoff.ts'
import { FileButton } from '@/components/FileButton.tsx'
import { runJob } from '../jobs.ts'
import { readScenes } from '../results.ts'
import {
  referenceTiming,
  rememberedTimings,
  rememberTimings,
  type ReferenceTiming,
} from './reference.ts'

async function measure(file: File | Asset, signal: AbortSignal, report: (s: string) => void) {
  let a =
    file instanceof File
      ? await new Uploader({ api }).upload(file, {
          signal,
          onProgress: ({ loaded }) =>
            report('Uploading · ' + Math.round((loaded * 100) / Math.max(file.size, 1)) + '%'),
        })
      : file
  report('Reading video…')
  for (let i = 0; !a.duration && i < 120; i++) {
    if (a.proxy === 'failed' && a.thumbnails === 'failed') break
    await sleep(300, signal)
    a = await api.asset(a.id, signal)
  }
  if (!a.duration || a.kind !== 'video')
    throw new Error('Could not read this video. Try another recording.')
  const duration = a.duration
  const detect = async () => {
    report('Finding cuts…')
    const job = await runJob(
      { api, events },
      { kind: 'scenes', assetId: a.id, payload: { assetId: a.id, provider: 'cpu' } },
      { signal, onProgress: (p) => report('Finding cuts · ' + Math.round(p * 100) + '%') },
    )
    return readScenes(job.result)
  }
  return referenceTiming(file.name, duration, a.scenes ?? (await detect()))
}

export function ReferencePicker({
  value,
  onChange,
  onBusy,
}: {
  value: ReferenceTiming | undefined
  onChange: (t: ReferenceTiming | undefined) => void
  onBusy: (b: boolean) => void
}) {
  const controller = useRef<AbortController | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(rememberedTimings)
  const [expanded, setExpanded] = useState(false)
  useEffect(
    () => () => {
      controller.current?.abort()
      onBusy(false)
    },
    [onBusy],
  )
  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    onBusy(false)
    setStatus('')
    setError('')
  }
  async function pick(file: File | Asset) {
    cancel()
    const ctrl = new AbortController()
    controller.current = ctrl
    onBusy(true)
    setStatus('Uploading…')
    try {
      const timing = await measure(file, ctrl.signal, (s) => {
        if (!ctrl.signal.aborted) setStatus(s)
      })
      if (!ctrl.signal.aborted) onChange(timing)
    } catch (e) {
      if (!ctrl.signal.aborted)
        setError(e instanceof Error ? e.message : 'Could not read the cuts.')
    } finally {
      if (controller.current === ctrl) {
        controller.current = null
        onBusy(false)
        setStatus('')
      }
    }
  }
  const update = (items: ReferenceTiming[]) => {
    if (rememberTimings(items)) {
      setSaved(items.slice(0, 8))
      setError('')
    } else setError('Could not save on this device. You can still apply the timing.')
  }
  const total = value?.lengths.reduce((sum, d) => sum + d, 0) ?? 0
  return (
    <section className="min-w-0 rounded-xl border border-line px-3 py-1">
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 text-left text-small font-medium"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        data-testid="reference-toggle"
      >
        <Scissors size={16} aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {value ? 'Timing · ' + value.name : 'Match a reference reel'}
        </span>
        <span className="text-xs text-muted">
          {status || (value ? value.lengths.length + ' shots' : expanded ? 'Close' : 'Optional')}
        </span>
      </button>
      {expanded && (
        <div className="flex flex-col gap-2 pb-2 text-small">
          <p className="text-muted">
            Upload a reel to your library. Only its cut timing is used. Your footage, song and
            length stay yours. Speech keeps its own pace.
          </p>
          {status ? (
            <button type="button" className="min-h-11 rounded-lg bg-surface-2" onClick={cancel}>
              Cancel analysis
            </button>
          ) : (
            <>
              {value && (
                <div data-testid="reference-ready">
                  <div className="my-1 flex h-6 gap-px overflow-hidden rounded-md" aria-hidden>
                    {value.lengths.slice(0, 80).map((d, i) => (
                      <span
                        key={i}
                        style={{ flexGrow: d, opacity: i % 2 ? 0.55 : 0.9 }}
                        className="min-w-px bg-accent"
                      />
                    ))}
                  </div>
                  <p>
                    {value.lengths.length} shots · {(total / 1e6).toFixed(1)} s · timing scales to
                    your reel
                  </p>
                  <div className="flex gap-3">
                    {!saved.some((t) => t.lengths.join() === value.lengths.join()) && (
                      <button
                        type="button"
                        className="min-h-11 font-semibold"
                        onClick={() => update([value, ...saved])}
                      >
                        Save timing on device
                      </button>
                    )}
                    <button
                      type="button"
                      className="min-h-11 text-muted"
                      onClick={() => onChange(undefined)}
                    >
                      Remove timing
                    </button>
                  </div>
                </div>
              )}
              <FileButton
                testId="reference-file"
                accept="video/*"
                multiple={false}
                onFiles={(files) => {
                  if (files[0]) void pick(files[0])
                }}
                className="min-h-11 rounded-lg bg-surface-2 font-semibold"
              >
                {value ? 'Try another reference' : 'Choose a video'}
              </FileButton>
              <LibraryReference onPick={(a) => void pick(a)} />
              {saved.map((t, i) => (
                <div key={i} className="flex items-center gap-1">
                  <button
                    type="button"
                    className="min-h-11 min-w-0 flex-1 truncate text-left"
                    onClick={() => onChange(t)}
                  >
                    {t.name} · {t.lengths.length} shots
                  </button>
                  <button
                    type="button"
                    className="grid size-11 place-items-center"
                    aria-label={'Forget ' + t.name}
                    onClick={() => update(saved.filter((_, j) => i !== j))}
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </section>
  )
}

function LibraryReference({ onPick }: { onPick: (a: Asset) => void }) {
  const { data } = useAssets()
  const clips = data?.filter((a) => a.kind === 'video' && a.duration)
  if (!clips?.length) return null
  return (
    <select
      aria-label="Reference from library"
      value=""
      className="h-11 w-full min-w-0 rounded-lg border border-line bg-surface px-2"
      onChange={(e) => {
        const a = clips.find((c) => c.id === e.target.value)
        if (a) onPick(a)
      }}
    >
      <option value="" disabled>
        Use a video from your library
      </option>
      {clips.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  )
}
