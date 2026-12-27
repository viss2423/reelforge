import { isIos } from '@/app/install.ts'
import type { ExportVideo } from './video.ts'

/** "40 %" while the video is on its way to this phone; undefined when it is not. */
export const gettingLabel = (v: ExportVideo): string | undefined => {
  if (!v.jobId || v.file || v.error) return undefined
  const part = `${Math.floor(v.part * 100)} %`
  return v.waiting ? `Waiting for the connection, ${part}` : `Getting the video, ${part}`
}

/**
 * What the two buttons really do. On an iPhone the share sheet is the way into Photos ("Save
 * Video"), and a download goes to the Files app.
 */
export const shareLabels = (
  canShare: boolean,
  tapAgain: boolean,
  getting?: string,
): { share: string; download: string } => {
  const ios = canShare && isIos()
  return {
    share: getting ?? (tapAgain ? 'Ready. Tap to open' : ios ? 'Save or share' : 'Share'),
    download: ios ? 'Save to Files' : canShare ? 'Save video' : 'Download',
  }
}
