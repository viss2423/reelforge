/**
 * How iOS treats the app's sound (Audio Session API, iOS 16.4+; nothing elsewhere).
 *
 * Web Audio counts as "ambient" by default, which the ring/silent switch mutes: the preview
 * of a reel would be silent on a phone in silent mode. `playback` is what video apps use.
 * It is claimed only while something plays, so music from another app can come back after,
 * and never during a voiceover: `playback` would cut the microphone.
 */
type SessionType = 'auto' | 'playback' | 'play-and-record'

interface AudioSession {
  type: SessionType
}

let playing = false
let recording = false

const apply = (): void => {
  const session = (
    globalThis.navigator as (Navigator & { audioSession?: AudioSession }) | undefined
  )?.audioSession
  if (!session) return
  const type = recording ? 'play-and-record' : playing ? 'playback' : 'auto'
  try {
    if (session.type !== type) session.type = type
  } catch {
    // Refused (an older draft of the API): the default still plays with the ringer on.
  }
}

export const setAudioPlaying = (on: boolean): void => {
  playing = on
  apply()
}

export const setAudioRecording = (on: boolean): void => {
  recording = on
  apply()
}
