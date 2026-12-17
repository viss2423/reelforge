import type { LibraryTrack } from '@reelforge/core'
import { Download } from 'lucide-react'
import { api } from '@/api/index.ts'
import { cn } from '@/lib/cn.ts'

/** Stream the full track to the browser's downloader without creating a timeline asset. */
export function TrackDownload({
  track,
  disabled,
  className,
}: {
  track: Pick<LibraryTrack, 'id' | 'title'>
  disabled?: boolean
  className?: string
}) {
  const label = `Download ${track.title}`
  return (
    <a
      data-testid="download-track"
      aria-label={label}
      title={label}
      href={disabled ? undefined : api.musicDownloadUrl(track.id)}
      download
      aria-disabled={disabled}
      className={cn(
        'pressable grid size-11 shrink-0 place-items-center rounded-full text-fg hover:bg-surface-2 aria-disabled:pointer-events-none aria-disabled:opacity-40',
        className,
      )}
    >
      <Download size={17} aria-hidden />
    </a>
  )
}
