/** Offered while a reel is being made: the moment when being told is worth something. */
import { useState } from 'react'
import { turnPushOn, usePushState } from '@/app/push.ts'
import { toast } from '@/components/Toast.tsx'
import { useReel } from '@/state/reels.ts'
import { useEditor } from '@/state/selectors.ts'

export function NotifyMe() {
  const state = usePushState()
  const reel = useReel(useEditor((s) => s.project?.id))?.state
  const [busy, setBusy] = useState(false)
  if (reel !== 'waiting' && reel !== 'working') return null
  if (state === 'on') return <p className="-mt-3 text-small text-white/75">You will be notified</p>
  if (state !== 'off') return null
  const ask = () => {
    setBusy(true)
    // (Straight from the tap: Safari refuses to ask otherwise.)
    turnPushOn()
      .catch((e: unknown) =>
        toast.error('Could not turn on', e instanceof Error ? e.message : undefined),
      )
      .finally(() => setBusy(false))
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={ask}
      className="pressable min-h-11 rounded-md bg-white/15 px-4 text-small font-medium text-white hover:bg-white/25 disabled:opacity-50"
    >
      Notify me when it is ready
    </button>
  )
}
