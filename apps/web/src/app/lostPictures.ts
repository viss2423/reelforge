/**
 * A picture that does not arrive because the computer is away (it installs an update, or the
 * signal is gone) is not a broken one. The screens replace a broken one by a placeholder, for
 * good; this one is asked for again when the computer is back.
 */
import { events, type EventSocket } from '@/api/index.ts'

export const keepLostPictures = (
  socket: Pick<EventSocket, 'state' | 'onReconnect'> = events,
): (() => void) => {
  const lost = new Set<HTMLImageElement>()
  const failed = (e: Event): void => {
    const img = e.target
    if (!(img instanceof HTMLImageElement) || socket.state === 'open') return
    if (!img.src.startsWith(`${location.origin}/api/`)) return
    // On its way down: the screen that shows the picture does not hear of it.
    e.stopImmediatePropagation()
    img.style.visibility = 'hidden'
    lost.add(img)
  }
  document.addEventListener('error', failed, true)
  const off = socket.onReconnect(() => {
    for (const img of lost) {
      img.style.visibility = ''
      // The same address again is a new request.
      if (img.isConnected) img.setAttribute('src', img.src)
    }
    lost.clear()
  })
  return () => {
    document.removeEventListener('error', failed, true)
    off()
  }
}
