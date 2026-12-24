import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn.ts'
import { PreviewCanvas } from './PreviewCanvas.tsx'
import { Transport } from './Transport.tsx'

/**
 * Preview + transport. Full screen uses the Fullscreen API where available and otherwise
 * (iPhone Safari only allows it for <video>) an immersive fixed overlay.
 */
export function PreviewArea({
  transportLeading,
  className,
}: {
  transportLeading?: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [native, setNative] = useState(false)
  const [immersive, setImmersive] = useState(false)

  useEffect(() => {
    const onChange = () => setNative(document.fullscreenElement === ref.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    if (!immersive) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setImmersive(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [immersive])

  const fullscreen = native || immersive
  const toggle = () => {
    if (native) void document.exitFullscreen()
    else if (immersive) setImmersive(false)
    else if (document.fullscreenEnabled && ref.current?.requestFullscreen)
      ref.current.requestFullscreen().catch(() => setImmersive(true))
    else setImmersive(true)
  }

  return (
    <div
      ref={ref}
      data-theme={fullscreen ? 'dark' : undefined}
      className={cn(
        '@container/stage flex min-h-0 min-w-0 flex-col',
        fullscreen ? 'bg-black' : 'bg-canvas',
        immersive && 'fixed inset-0 z-[45] pt-safe pr-safe pb-safe pl-safe',
        className,
      )}
    >
      <PreviewCanvas className="flex-1 px-2 pt-2 pb-1 lg:p-3" />
      <Transport
        fullscreen={fullscreen}
        onToggleFullscreen={toggle}
        leading={fullscreen ? undefined : transportLeading}
      />
    </div>
  )
}
