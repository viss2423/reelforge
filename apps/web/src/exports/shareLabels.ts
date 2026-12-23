import { isIos } from '@/app/install.ts'

/**
 * What the two buttons really do. On an iPhone the share sheet is the way into Photos ("Save
 * Video"), and a download goes to the Files app.
 */
export const shareLabels = (
  canShare: boolean,
  tapAgain: boolean,
): { share: string; download: string } => {
  const ios = canShare && isIos()
  return {
    share: tapAgain ? 'Ready. Tap to open' : ios ? 'Save or share' : 'Share',
    download: ios ? 'Save to Files' : canShare ? 'Save video' : 'Download',
  }
}
