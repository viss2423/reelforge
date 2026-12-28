/**
 * WebAudio mix for the preview.
 *
 * Graph: AudioBufferSourceNode (per piece) → GainNode (per voice: volume, fades, ducking
 * automation) → master GainNode → DynamicsCompressor configured as a brick-wall-ish limiter
 * → destination. Pieces are scheduled ~{@link LOOKAHEAD_US} ahead on the AudioContext
 * timeline, which is sample-accurate and immune to main-thread jank; the video clock slaves
 * itself to the audio output time (see clock.ts), so A/V stay locked.
 *
 * Speed: `playbackRate` = clip speed. WebAudio has no pitch-preserving time-stretch, so
 * `preservePitch` is approximated (pitch shifts with speed in the preview; the export uses
 * rubberband). Speed ramps use the clip's base speed for audio.
 *
 * Overlay sound: one extra looping buffer (a trending sound's official preview) can play
 * through the master bus, phase-locked to the timeline (timeline t ↔ t mod clip length).
 *
 * The AudioContext opens the audio device, which blocks the page (0.2-1.9 s on a busy
 * computer). It is made in the first tap that wants sound, not when a reel opens. Decoding
 * ahead needs no device: {@link AudioEngine.decode} runs on an OfflineAudioContext.
 *
 * iOS: an AudioContext runs only when it is made and resumed inside a user gesture (with a
 * 1-sample buffer, which WebKit requires): {@link AudioEngine.wake}, {@link AudioEngine.prime}.
 * One made outside a gesture starts with the next one.
 * A call or Siri puts it in WebKit's own `interrupted` state; {@link AudioEngine.onInterrupted}.
 */
import { setAudioPlaying } from '../../lib/audioSession.ts'
import type { MediaFiles } from '../media/mediaFile.ts'
import {
  gainBreakpoints,
  PiecePlanner,
  toCtxTime,
  type AudioAnchor,
  type PieceStart,
} from './schedule.ts'
import { AudioSegments, cutByHost, SEGMENT_US } from './segments.ts'
import { duckIntervals, type Interval, type Voice } from './voices.ts'

/** How far ahead (us) sources and automation are scheduled. */
export const LOOKAHEAD_US = 1_000_000
/** Rate audio is decoded at ahead of time: that of the export and of nearly every device. */
const DECODE_RATE = 48_000
/** Delay between play() and the first sample (s): room to schedule without clipping. */
const START_LEAD_S = 0.05
/** Fade applied when stopping, to avoid clicks (s). */
const STOP_FADE_S = 0.015
/** Let the stop fade finish and brief transport taps reuse the hardware. */
const IDLE_MS = 1000
/** A device woken up that has played nothing after this long never will: a slow one took 3.6 s. */
const DEAD_MS = 5000

interface Output {
  ctx: AudioContext
  master: GainNode
}

interface VoiceNode {
  gain: GainNode
  /** Timeline time up to which automation is scheduled. */
  until: number
}

export interface AudioEngineOptions {
  files: MediaFiles
  /** Proxy/original URL for an asset id. */
  urlOf(assetId: string): string | undefined
  /** Decoded-audio cache budget in bytes. */
  cacheBytes: number
}

export class AudioEngine {
  #out: Output | undefined
  #decoder: OfflineAudioContext | undefined
  readonly #segments: AudioSegments
  readonly #opts: AudioEngineOptions
  readonly #planner = new PiecePlanner()
  readonly #starts: PieceStart[] = []
  readonly #bp: number[] = []
  #voices: Voice[] = []
  #voicesKey = '[]'
  #duck: Interval[] = []
  #nodes = new Map<Voice, VoiceNode>()
  #sources = new Set<AudioBufferSourceNode>()
  #anchor: AudioAnchor | undefined
  #playing = false
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  #rest: 'paused' | 'hidden' | undefined
  #suspending = false
  #interrupted = false
  #watchTimer: ReturnType<typeof setTimeout> | undefined
  #resuming: Promise<void> | undefined
  #destroyed = false
  #unlockCleanup: (() => void) | undefined
  #overlay: { buffer: AudioBuffer; gain: GainNode | undefined } | undefined
  #overlaySrc: AudioBufferSourceNode | undefined
  /** Latest idle prefetch waiting for a file's index, in timeline microseconds. */
  #prefetchAt: number | undefined

  constructor(opts: AudioEngineOptions) {
    this.#opts = opts
    this.#segments = new AudioSegments(() => this.#decodeCtx(), opts.files, opts.cacheBytes)
    this.#segments.onReady = (what) => {
      if (this.#playing && this.#anchor) this.schedule(this.#nowTimeline())
      // Retrying on every decoded segment could refill an evicted one indefinitely.
      else if (what === 'index' && this.#prefetchAt !== undefined) this.prefetch(this.#prefetchAt)
    }
  }

  #decodeCtx(): BaseAudioContext {
    return (this.#decoder ??= new OfflineAudioContext(2, 1, DECODE_RATE))
  }

  /** Decode a whole encoded file (detaches `data`). */
  decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.#decodeCtx().decodeAudioData(data)
  }

  /** The device's context; undefined until something had to be heard. */
  get ctx(): AudioContext | undefined {
    return this.#out?.ctx
  }

  /**
   * Open the audio device. In a user gesture this must run before anything asynchronous.
   * Undefined when there is none to be had: the reel plays without sound until the next Play.
   */
  #open(): Output | undefined {
    if (this.#out) return this.#out
    let ctx: AudioContext
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' })
    } catch {
      return undefined
    }
    ctx.onstatechange = this.#onState
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -1
    limiter.knee.value = 0
    limiter.ratio.value = 20
    limiter.attack.value = 0.003
    limiter.release.value = 0.1
    const master = ctx.createGain()
    master.connect(limiter).connect(ctx.destination)
    this.#out = { ctx, master }
    this.#blip(ctx)
    if (!this.running) this.#resume()
    // Opened by code rather than by a tap: the browser holds it until the next one.
    this.#unlock()
    return this.#out
  }

  #blip(ctx: AudioContext): void {
    const s = ctx.createBufferSource()
    s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate)
    s.connect(ctx.destination)
    s.start()
  }

  /**
   * A tap whose sound comes later (after a download): open the device while the browser still
   * counts it as the user's doing.
   */
  prime(): void {
    if (!this.#destroyed && !this.running) this.#open()
  }

  /** True when the context is running (unlocked) — only then is audio the master clock. */
  get running(): boolean {
    return this.#out?.ctx.state === 'running'
  }

  /** A new context reports `running` before the device has played anything (up to seconds). */
  get ticking(): boolean {
    return this.running && this.#out!.ctx.currentTime > 0
  }

  /** What sound for time t still waits for: the device starting, or the sound itself. */
  starting(t: number): 'device' | 'sound' | undefined {
    if (this.#destroyed || !this.#out) return undefined
    if (this.loading(t)) return 'sound'
    if (!this.running || this.#suspending)
      return this.#suspending || this.#resuming ? 'device' : undefined
    return this.ticking ? undefined : 'device'
  }

  /** True while sound that is due at t has not arrived. */
  loading(t: number): boolean {
    return this.#voices.some((v) => {
      if (t < v.start || t >= v.end) return false
      const p = this.#pieceAt(v, t)
      return p === 'probing' || (p !== undefined && this.#segments.pending(p.url, p.seg, v.reverse))
    })
  }

  /** True when the music due at t is not here: on its way, or it could not be fetched. */
  songMissing(t: number): boolean {
    return this.#voices.some((v) => {
      if (!v.music || t < v.start || t >= v.end) return false
      const p = this.#pieceAt(v, t)
      if (!p || p === 'probing') return p === 'probing'
      if (this.#segments.get(p.url, p.seg, v.reverse)) return false
      return !this.#segments.failed(p.url) || this.#segments.lost(p.url)
    })
  }

  /** True when sound that is due at t could not be fetched. */
  lost(t: number): boolean {
    return this.#voices.some((v) => {
      const url = t >= v.start && t < v.end ? this.#opts.urlOf(v.assetId) : undefined
      return url !== undefined && this.#segments.lost(url)
    })
  }

  /** Whether sound of this file is here already. */
  holds(url: string): boolean {
    return this.#segments.has(url)
  }

  retryLost(): void {
    this.#segments.retryLost()
  }

  get anchor(): AudioAnchor | undefined {
    return this.#anchor
  }

  get decodedBytes(): number {
    return this.#segments.bytes
  }

  /** Until the context first runs, every gesture tries to resume it. */
  #unlock(): void {
    if (this.#destroyed || this.running || this.#unlockCleanup) return
    const target = globalThis.window as EventTarget | undefined
    if (!target) return
    const events = ['pointerdown', 'touchend', 'keydown', 'click'] as const
    const onGesture = (): void => {
      if (!this.#out || this.running) return
      this.#blip(this.#out.ctx)
      this.#resume()
    }
    const cleanup = (): void => {
      for (const e of events) target.removeEventListener(e, onGesture, true)
      this.#unlockCleanup = undefined
    }
    for (const e of events) target.addEventListener(e, onGesture, true)
    this.#unlockCleanup = cleanup
  }

  /** Only the transport knows whether stop() means pause or just a frame wait. */
  idle(immediate = false): void {
    if (this.#destroyed || this.#playing) return
    if (immediate) this.#prefetchAt = undefined
    this.#rest = immediate ? 'hidden' : 'paused'
    clearTimeout(this.#idleTimer)
    if (immediate) this.#suspend()
    else this.#idleTimer = setTimeout(() => this.#suspend(), IDLE_MS)
  }

  #suspend(): void {
    const ctx = this.#out?.ctx
    if (
      !ctx ||
      this.#destroyed ||
      !this.#rest ||
      this.#playing ||
      this.#suspending ||
      ctx.state === 'suspended' ||
      ctx.state === 'closed'
    )
      return
    this.#suspending = true
    const settled = () => {
      this.#suspending = false
      if (this.#destroyed) return
      if (this.#rest) return setAudioPlaying(false)
      // A tap can arrive before suspend() has changed the reported state.
      if (this.running) this.#ready()
      else this.#resume()
    }
    void ctx.suspend().then(settled, settled)
  }

  /** Called synchronously in the play gesture, before waiting for the picture. */
  wake(): void {
    if (this.#destroyed) return
    clearTimeout(this.#idleTimer)
    this.#rest = undefined
    setAudioPlaying(true)
    if (!this.#out) this.#open()
    else {
      if (!this.running || this.#suspending) this.#resume()
      this.#watch(this.#out.ctx)
    }
  }

  /**
   * After the app was in the background WebKit's `resume()` may never settle, or the context says
   * `running` while its time stands still (WebKit bugs 281566, 263627, 291892). Nothing brings such
   * a context back, and every later Play would be silent: it is replaced. Where the browser starts
   * the new one only in a tap, the next tap anywhere does (`#unlock`).
   */
  #watch(ctx: AudioContext): void {
    const from = ctx.currentTime
    clearTimeout(this.#watchTimer)
    this.#watchTimer = setTimeout(() => {
      if (this.#destroyed || this.#rest || this.#out?.ctx !== ctx) return
      if (ctx.currentTime > from + 0.05) return
      this.#stopSources(false)
      this.#overlay?.gain?.disconnect()
      if (this.#overlay) this.#overlay.gain = undefined
      this.#anchor = undefined
      this.#resuming = undefined
      this.#suspending = false
      this.#interrupted = false
      this.#unlockCleanup?.()
      ctx.onstatechange = null
      void ctx.close().catch(() => undefined)
      this.#out = undefined
      this.#open()
    }, DEAD_MS)
  }

  #resume(): void {
    const pending = this.#out!.ctx.resume()
    this.#resuming = pending
    const settled = () => {
      if (this.#resuming !== pending) return
      this.#resuming = undefined
      this.#ready()
    }
    void pending.then(settled, settled)
  }

  #ready(): void {
    if (this.#destroyed || this.#suspending || !this.running) return
    this.#unlockCleanup?.()
    // A late resume or the initial WebKit gesture can finish after pause.
    if (this.#rest) this.idle(this.#rest === 'hidden')
    else if (this.#playing && !this.#anchor) this.onUnlock?.()
  }

  readonly #onState = (): void => {
    const state = this.#out?.ctx.state as AudioContextState | 'interrupted' | undefined
    if (state === 'interrupted') {
      this.#interrupted = true
      if (this.#playing) this.onInterrupted?.()
    } else if (state === 'running' && this.#interrupted) {
      // WebKit restarts the output by itself afterwards, playing or not.
      this.#interrupted = false
      this.#ready()
    }
  }

  /** The system took the sound away (a call, Siri, an alarm) while playing. */
  onInterrupted: (() => void) | undefined

  /** Called when the engine needs to anchor running playback to the latest playhead. */
  onUnlock: (() => void) | undefined

  /**
   * Return true when the mix changes. Unrelated updates (a photo arriving, for example)
   * leave both playback and any pending prefetch alone.
   */
  setVoices(voices: Voice[]): boolean {
    const key = JSON.stringify(voices.map((v) => [this.#opts.urlOf(v.assetId), v]))
    if (key === this.#voicesKey) return false
    this.#prefetchAt = undefined
    this.#voicesKey = key
    this.#voices = voices
    this.#duck = duckIntervals(voices)
    const urls = new Set<string>()
    for (const v of voices) {
      const u = this.#opts.urlOf(v.assetId)
      if (u) urls.add(u)
    }
    this.#segments.retain(urls)
    if (this.#playing && this.#anchor && this.#out) {
      const t = this.#nowTimeline()
      this.#stopSources(false)
      this.#anchor = { t, ctxTime: this.#out.ctx.currentTime + START_LEAD_S }
      this.schedule(t)
      this.#startOverlay(this.#anchor)
    }
    return true
  }

  /** Warm the cache for audio around timeline time t (seek / idle). */
  prefetch(t: number): void {
    this.#prefetchAt = undefined
    for (const v of this.#voices) {
      if (t < v.start - LOOKAHEAD_US || t >= v.end) continue
      const p = this.#pieceAt(v, t)
      if (p === 'probing') {
        if (!this.#playing) this.#prefetchAt = t
        continue
      }
      if (!p) continue
      this.#segments.get(p.url, p.seg, v.reverse)
      // The host needs a second or two to cut a piece: the next one is asked for right away.
      if (!cutByHost(p.url)) continue
      const later = Math.max(t, v.start) + SEGMENT_US / v.speed
      const next = this.#pieceAt(v, Math.min(v.end - 1, later))
      if (next && next !== 'probing') this.#segments.get(next.url, next.seg, v.reverse)
    }
  }

  /** Which decoded piece a voice needs at t (its start, when t is before it). */
  #pieceAt(v: Voice, t: number): { url: string; seg: number } | 'probing' | undefined {
    const url = this.#opts.urlOf(v.assetId)
    if (!url) return undefined
    const seg = this.#segments.segmentLength(url)
    if (seg === undefined) return this.#segments.failed(url) ? undefined : 'probing'
    const local = Math.max(t, v.start) - v.start
    const src = v.reverse ? v.in + (v.end - v.start - local) * v.speed : v.in + local * v.speed
    return { url, seg: Math.floor(Math.max(0, src - (v.reverse ? 1 : 0)) / seg) }
  }

  /**
   * Start playback at timeline time t. Returns the AudioContext time at which t will be
   * heard (the master-clock anchor), or undefined when the context is locked.
   */
  play(t: number): number | undefined {
    if (this.#destroyed) return undefined
    this.#stopSources(false)
    this.#playing = true
    if (this.#rest) this.wake()
    const out = this.#open()
    if (!out) return undefined
    const { ctx, master } = out
    if (!this.running || this.#suspending) {
      this.#anchor = undefined
      if (!this.#resuming && !this.#suspending) this.#resume()
      return undefined
    }
    master.gain.cancelScheduledValues(ctx.currentTime)
    master.gain.setValueAtTime(1, ctx.currentTime)
    this.#anchor = { t, ctxTime: ctx.currentTime + START_LEAD_S }
    this.schedule(t)
    this.#startOverlay(this.#anchor)
    return this.#anchor.ctxTime
  }

  /**
   * Plays `buffer` looped under the mix, aligned so timeline t hears buffer time
   * t mod duration (undefined removes it). Takes effect immediately while playing.
   */
  setOverlay(buffer: AudioBuffer | undefined): void {
    this.#stopOverlay()
    this.#overlay?.gain?.disconnect()
    this.#overlay = buffer && { buffer, gain: undefined }
    if (this.#playing && this.#anchor && this.#out && this.running) {
      const t = this.#nowTimeline()
      this.#startOverlay({ t, ctxTime: this.#out.ctx.currentTime + START_LEAD_S })
    }
  }

  get hasOverlay(): boolean {
    return this.#overlay !== undefined
  }

  #startOverlay(a: AudioAnchor): void {
    const o = this.#overlay
    if (!o || !this.#out || o.buffer.duration <= 0) return
    const { ctx, master } = this.#out
    if (!o.gain) {
      o.gain = ctx.createGain()
      o.gain.connect(master)
    }
    const src = ctx.createBufferSource()
    src.buffer = o.buffer
    src.loop = true
    src.connect(o.gain)
    const late = Math.max(0, ctx.currentTime - a.ctxTime)
    src.start(a.ctxTime + late, (a.t / 1e6 + late) % o.buffer.duration)
    this.#overlaySrc = src
  }

  #stopOverlay(at = 0): void {
    const src = this.#overlaySrc
    if (!src) return
    this.#overlaySrc = undefined
    try {
      src.stop(at)
    } catch {
      // already stopped
    }
    if (at > 0) setTimeout(() => src.disconnect(), STOP_FADE_S * 1000 + 50)
    else src.disconnect()
  }

  stop(): void {
    this.#playing = false
    this.#stopSources(true)
    this.#anchor = undefined
  }

  /** Timeline time currently being heard (approx.; the engine clock is authoritative). */
  #nowTimeline(): number {
    const a = this.#anchor!
    return a.t + Math.max(0, this.#out!.ctx.currentTime - a.ctxTime) * 1e6
  }

  // planner callbacks as fields: the per-frame schedule() allocates no closures
  readonly #segLen = (v: Voice): number | undefined => {
    const u = this.#opts.urlOf(v.assetId)
    return u ? this.#segments.segmentLength(u) : undefined
  }

  readonly #segReady = (v: Voice, seg: number): boolean => {
    const u = this.#opts.urlOf(v.assetId)
    return u !== undefined && this.#segments.get(u, seg, v.reverse) !== undefined
  }

  /** Schedule everything due in [t, t + LOOKAHEAD]. Called from the frame loop. */
  schedule(t: number): void {
    const a = this.#anchor
    if (!this.#playing || !a || !this.running) return
    const from = Math.max(t, a.t)
    const to = from + LOOKAHEAD_US
    const n = this.#planner.plan(this.#voices, from, to, this.#segLen, this.#segReady, this.#starts)
    for (let i = 0; i < n; i++) this.#startPiece(this.#starts[i]!, a)
    for (const v of this.#voices) {
      if (v.end <= from || v.start >= to) continue
      this.#automate(v, from, to, a)
    }
    // keep upcoming segments decoding before they are due
    this.prefetch(to)
  }

  #voiceNode(v: Voice): VoiceNode {
    let node = this.#nodes.get(v)
    if (!node) {
      const { ctx, master } = this.#out!
      const gain = ctx.createGain()
      gain.connect(master)
      node = { gain, until: -1 }
      this.#nodes.set(v, node)
    }
    return node
  }

  #automate(v: Voice, from: number, to: number, a: AudioAnchor): void {
    const node = this.#voiceNode(v)
    const start = Math.max(from, node.until)
    if (start >= to) return
    const pairs = gainBreakpoints(v, this.#duck, start, to, this.#bp)
    const g = node.gain.gain
    const now = this.#out!.ctx.currentTime
    for (let i = 0; i < pairs; i++) {
      const when = Math.max(now, toCtxTime(a, this.#bp[2 * i]!))
      const val = this.#bp[2 * i + 1]!
      if (i === 0 && node.until < 0) g.setValueAtTime(val, when)
      else g.linearRampToValueAtTime(val, when)
    }
    node.until = to
  }

  #startPiece(p: PieceStart, a: AudioAnchor): void {
    const v = this.#voices[p.voice]!
    const url = this.#opts.urlOf(v.assetId)
    const seg = url ? this.#segments.segmentLength(url) : undefined
    const buf = url && seg !== undefined ? this.#segments.get(url, p.seg, v.reverse) : undefined
    if (!buf || seg === undefined) return
    const segStart = p.seg * seg
    // offset inside the (possibly reversed) buffer, in seconds of SOURCE time
    const offset = v.reverse
      ? (segStart + Math.min(seg, buf.duration * 1e6) - p.srcEnd) / 1e6
      : (p.srcStart - segStart) / 1e6
    const dur = (p.srcEnd - p.srcStart) / 1e6
    if (offset >= buf.duration || dur <= 0) return
    const { ctx } = this.#out!
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = v.speed
    src.connect(this.#voiceNode(v).gain)
    const when = toCtxTime(a, p.when)
    const late = Math.max(0, ctx.currentTime - when)
    src.start(when + late, Math.max(0, offset + late * v.speed), Math.max(0, dur - late * v.speed))
    src.onended = () => {
      src.disconnect()
      this.#sources.delete(src)
    }
    this.#sources.add(src)
  }

  #stopSources(fade: boolean): void {
    if (!this.#out) return // nothing was ever started
    const now = this.#out.ctx.currentTime
    if (fade && this.#sources.size > 0) {
      const g = this.#out.master.gain
      g.cancelScheduledValues(now)
      g.setValueAtTime(g.value, now)
      g.linearRampToValueAtTime(0, now + STOP_FADE_S)
    }
    for (const s of this.#sources) {
      s.onended = null
      try {
        s.stop(fade ? now + STOP_FADE_S : 0)
      } catch {
        // already stopped
      }
    }
    this.#sources.clear()
    this.#stopOverlay(fade ? now + STOP_FADE_S : 0)
    for (const n of this.#nodes.values()) {
      n.gain.gain.cancelScheduledValues(now)
      const node = n.gain
      if (fade) setTimeout(() => node.disconnect(), STOP_FADE_S * 1000 + 50)
      else node.disconnect()
    }
    this.#nodes = new Map()
    this.#planner.reset()
  }

  destroy(): void {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#segments.onReady = undefined
    clearTimeout(this.#idleTimer)
    clearTimeout(this.#watchTimer)
    this.#resuming = undefined
    this.onUnlock = undefined
    this.onInterrupted = undefined
    const ctx = this.#out?.ctx
    if (ctx) ctx.onstatechange = null
    setAudioPlaying(false)
    this.stop()
    this.#overlay?.gain?.disconnect()
    this.#overlay = undefined
    this.#unlockCleanup?.()
    this.#segments.clear()
    void ctx?.close().catch(() => undefined)
  }
}
