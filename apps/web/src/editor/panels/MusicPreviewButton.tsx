import { Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/index.ts'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { editorStore } from '@/state/editorStore.ts'
import { describeError } from './model/commands.ts'

// One on-demand sample across Remix, Trends and the library. Each play owns
// its element, so late events can't stop a newer sample of the same track.
let active: (() => void) | undefined

export const stopMusicPreview = () => active?.()

export function MusicPreviewButton({ track }: { track: { id: string; title: string } }) {
  const [previewing, setPreviewing] = useState(false)
  const sample = useRef<{ id: string; stop: () => void } | undefined>(undefined)
  useEffect(
    () => () => {
      if (sample.current?.id === track.id) sample.current.stop()
    },
    [track.id],
  )

  const toggle = () => {
    if (sample.current) {
      sample.current.stop()
      return
    }
    stopMusicPreview()
    const audio = new Audio()
    const finish = () => {
      if (active !== finish) return
      active = undefined
      sample.current = undefined
      unsubscribe()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', finish)
      audio.removeEventListener('error', failed)
      audio.removeEventListener('ended', finish)
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      setPreviewing(false)
    }
    const failed = () => {
      if (active !== finish) return
      finish()
      toast.error("Couldn't play the preview", 'The host could not fetch this track')
    }
    const visibility = () => {
      if (document.hidden) finish()
    }
    editorStore.getState().setPlaying(false)
    const unsubscribe = editorStore.subscribe((s) => {
      if (s.playing) finish()
    })
    active = finish
    sample.current = { id: track.id, stop: finish }
    audio.addEventListener('ended', finish)
    audio.addEventListener('error', failed)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', finish)
    audio.src = api.musicPreviewUrl(track.id)
    setPreviewing(true)
    void audio.play().catch((err: unknown) => {
      if (active !== finish) return
      finish()
      toast.error("Couldn't play the preview", describeError(err))
    })
  }

  return (
    <button
      type="button"
      aria-label={previewing ? `Stop preview of ${track.title}` : `Preview ${track.title}`}
      aria-pressed={previewing}
      title={previewing ? 'Stop preview' : 'Play a 10-second sample'}
      onClick={toggle}
      className={cn(
        'pressable grid size-11 shrink-0 place-items-center rounded-full transition-colors',
        previewing ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-fg hover:bg-surface-3',
      )}
    >
      {previewing ? (
        <Pause size={16} fill="currentColor" />
      ) : (
        <Play size={16} fill="currentColor" className="ml-0.5" />
      )}
    </button>
  )
}
