/**
 * Two-way binding between the editor store and a preview engine (or, when the engine is
 * unavailable, a plain clock so transport and timeline playback still work).
 *
 * Store → engine: project/assets changes → `setProject` (the engine diffs internally);
 * `playing` → play/pause; playhead moves made by the USER → `seek`.
 * Engine → store: `time` → playhead with source 'engine' (so it isn't echoed back as a
 * seek); play/pause/ended → `playing`.
 */
import type { Project } from '@reelforge/core'
import type { PreviewEngine } from '@/preview/index.ts'
import type { EditorStoreApi } from '@/state/editorStore.ts'
import { timelineEnd } from '@/state/selectors.ts'
import { onPrimeSound, soundPreviewStore } from '../soundPreview.ts'
import { previewOverride, subscribePreviewOverride } from './previewOverride.ts'

export interface BindOptions {
  /** Buffering state changes (spinner overlay). */
  onWaiting?: (waiting: false | 'picture' | 'sound') => void
  onSoundUnavailable?: (unavailable: boolean) => void
  onPictureUnavailable?: (unavailable: boolean) => void
  /** Calls back when the computer is there again. Answers with the stop. */
  onReconnect?: (cb: () => void) => () => void
}

export const bindPreviewEngine = (
  engine: PreviewEngine,
  store: EditorStoreApi,
  opts: BindOptions = {},
): (() => void) => {
  const s0 = store.getState()
  if (s0.project) engine.setProject(s0.project, s0.assets)
  engine.seek(s0.playhead)
  if (s0.playing) engine.play()
  opts.onWaiting?.(false)

  /**
   * What goes on playing after another version of the reel has come from the host: that one is
   * shown when the reel stands, not in the middle of a song. (Edits made here are seen at once:
   * they do not change the revision.)
   */
  let played: Project | undefined

  const unsubStore = store.subscribe((s, prev) => {
    // While a gesture previews its result the override wins; the store project returns
    // when the override is cleared.
    if (s.project && (s.project !== prev.project || s.assets !== prev.assets)) {
      if (s.project !== prev.project) {
        const came =
          s.project.id === prev.project?.id &&
          s.project.revision !== prev.project.revision &&
          s.project.tracks !== prev.project.tracks
        const same = s.project.tracks === prev.project?.tracks
        if (!came && !same) played = undefined
        else if (came && s.playing && prev.playing) played ??= prev.project ?? undefined
      }
      engine.setProject(previewOverride() ?? played ?? s.project, s.assets)
    }
    if (played && s.project && (!s.playing || s.playheadSource === 'user')) {
      played = undefined
      engine.setProject(previewOverride() ?? s.project, s.assets)
    }
    if (s.playhead !== prev.playhead && s.playheadSource === 'user') engine.seek(s.playhead)
    if (s.playing !== prev.playing && s.playing !== engine.playing) {
      if (s.playing) engine.play()
      else engine.pause()
    }
  })

  const unsubOverride = subscribePreviewOverride((p) => {
    const s = store.getState()
    const project = p ?? played ?? s.project
    if (project) engine.setProject(project, s.assets)
  })

  const applySound = (audio: ArrayBuffer | undefined) =>
    void engine.setSoundPreview?.(audio).catch(() => soundPreviewStore.getState().stop())
  if (soundPreviewStore.getState().audio) applySound(soundPreviewStore.getState().audio)
  const unsubSound = soundPreviewStore.subscribe((s, prev) => {
    if (s.audio !== prev.audio) applySound(s.audio)
  })

  onPrimeSound(() => engine.primeSound?.())

  const offs = [
    engine.on('time', (t) => {
      opts.onWaiting?.(false)
      store.getState().setPlayhead(t, 'engine')
    }),
    engine.on('play', () => store.getState().setPlaying(true)),
    engine.on('pause', () => {
      opts.onWaiting?.(false)
      store.getState().setPlaying(false)
    }),
    engine.on('ended', (t) => {
      store.getState().setPlayhead(t, 'engine')
      store.getState().setPlaying(false)
    }),
    engine.on('waiting', () => opts.onWaiting?.(engine.waitingFor ?? 'picture')),
    engine.on('sound-status', () => opts.onSoundUnavailable?.(engine.soundUnavailable)),
    engine.on('picture-status', () => opts.onPictureUnavailable?.(engine.pictureUnavailable)),
    opts.onReconnect?.(() => engine.retryPicture?.()) ?? (() => undefined),
  ]

  return () => {
    unsubStore()
    unsubOverride()
    unsubSound()
    onPrimeSound(undefined)
    for (const off of offs) off()
  }
}

/**
 * Fallback playback clock used when no preview engine is available: advances the playhead
 * in real time while `playing`, stopping at the end of the timeline. Pressing play at the
 * end restarts from 0, like a video player.
 */
export const startFallbackClock = (
  store: EditorStoreApi,
  raf: (cb: FrameRequestCallback) => number = requestAnimationFrame,
  caf: (id: number) => void = cancelAnimationFrame,
): (() => void) => {
  let frame = 0
  let last = 0
  const tick = (now: number) => {
    const s = store.getState()
    if (!s.playing) return
    const end = timelineEnd(s.project)
    const next = s.playhead + Math.round((now - last) * 1000)
    last = now
    if (next >= end) {
      s.setPlayhead(end, 'engine')
      s.setPlaying(false)
      return
    }
    s.setPlayhead(next, 'engine')
    frame = raf(tick)
  }
  const start = () => {
    const s = store.getState()
    const end = timelineEnd(s.project)
    if (end === 0) {
      s.setPlaying(false)
      return
    }
    if (s.playhead >= end) s.setPlayhead(0)
    last = performance.now()
    frame = raf(tick)
  }
  if (store.getState().playing) start()
  const unsub = store.subscribe((s, prev) => {
    if (s.playing === prev.playing) return
    caf(frame)
    if (s.playing) start()
  })
  return () => {
    unsub()
    caf(frame)
  }
}
