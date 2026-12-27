/**
 * The preview engine: owns the frame loop and wires the timeline index, decoders, WebGL
 * compositor, libass text layer and WebAudio mix together. See README.md for the design.
 *
 * Frame loop (rAF):
 *   clock.tick (audio-mastered while playing) → TimelineIndex.resolve(t) → pool.update
 *   (visible + 1 s look-ahead) → source.want() → compose layers → present → text.render(t)
 *   → audio.schedule(t) → adaptive quality.
 * While paused the loop only runs until every visible source shows its exact frame, so an
 * idle editor costs nothing. A paused frame still waiting for pixels is not re-composited
 * every animation frame: it re-renders when a source reports progress (MediaStats.wake,
 * image and LUT loads), with a slow safety re-check — on a busy phone or a CPU-starved
 * runner (software GL) the busy loop would otherwise hog the main thread and delay input.
 */
import {
  AUDIO_PROXY_MIN,
  BACKGROUND_BLUR_SIGMA,
  buildAss,
  letterboxBar,
  MATTE_FEATHER_SIGMA,
  type Asset,
  type Clip,
  type MediaClip,
  type Project,
  type Us,
} from '@reelforge/core'
import { AudioEngine } from './audio/engine.ts'
import { collectVoices } from './audio/voices.ts'
import { audioOutputTime, PlaybackClock } from './clock.ts'
import { BLEND_ID } from './color/keying.ts'
import { adjustUniforms, chromaKeyUniforms, hexToRgb } from './color/uniforms.ts'
import {
  BG_MODE,
  Compositor,
  createLayerDraw,
  type LayerDraw,
  type TargetName,
} from './gl/compositor.ts'
import { GlError } from './gl/context.ts'
import { LutStore } from './gl/lut.ts'
import { TRANSITION_ID } from './gl/transitions.ts'
import { resetEffectState } from './effects/effects.ts'
import type { PreviewEngine, PreviewEngineOptions, PreviewEvent, PreviewStats } from './index.ts'
import { HttpByteSource } from './media/byteSource.ts'
import { ElementSource } from './media/element.ts'
import { ImageCache, ImageSource } from './media/image.ts'
import { MediaFiles } from './media/mediaFile.ts'
import { poolKey, SourcePool } from './media/pool.ts'
import { createMediaStats, type PixelSource } from './media/source.ts'
import { hasWebCodecs, WebCodecsSource } from './media/webcodecs.ts'
import { AdaptiveQuality, type QualityMode } from './quality.ts'
import type { TextLayer } from './text/textLayer.ts'
import {
  CANVAS_H,
  CANVAS_W,
  BACKGROUND_BLUR_PX,
  computeFill,
  computeLayer,
  trueShape,
  type LayerContext,
  type SourceInfo as LayerSource,
} from './timeline/layers.ts'
import { CoverIndex } from './timeline/covered.ts'
import {
  createFramePlan,
  type FramePlan,
  type Slot,
  TimelineIndex,
  type VisualClip,
} from './timeline/resolve.ts'
import { sourceRateAt, sourceTimeAt } from './timeline/sourceTime.ts'

/** Pictures that failed are asked for again after this long (ms), doubled so many times. */
const RETRY_MS = 1000
const RETRIES = 6

/** Decode-ahead horizon while playing (us). */
const PLAY_HORIZON_US = 1_000_000
/** Look-ahead while paused: pre-roll the next clip's first frame for instant play. */
const PAUSE_HORIZON_US = 300_000
/** Consecutive starved frames before playback stalls and emits 'waiting'. */
const STALL_FRAMES = 8
/** A nearby frame can bridge decoder jitter. A frame from an old seek cannot. */
const MAX_VIDEO_DRIFT_US = 120_000
/** Safety re-check (ms) of a paused frame that is still waiting for pixels. */
const PAUSED_RECHECK_MS = 500
/** Play holds the first frame this long at most for the audio device to start. */
const SOUND_HOLD_MS = 2000
/** A device that takes longer than this is worth saying: nothing moves meanwhile. */
const SAY_DEVICE_MS = 1000
/** And this long for the sound itself: a reel does not run on without its song. */
const SOUND_LOAD_MS = 20_000
/** Playback stops this long before the song runs dry: no silence, and nothing of it is lost. */
const DRY_AHEAD_US = 80_000
/** The most that one frame counts of it. */
const FRAME_GAP_MS = 500
/** A wait shorter than this is not worth saying. */
const SAY_WAIT_MS = 250
/** Running AudioContexts can report a frozen clock when their output device is unavailable. */
const AUDIO_CLOCK_CHECK_MS = 500
/** ASS regeneration debounce (ms). */
const ASS_DEBOUNCE_MS = 50

const PHOTO_LARGE = 2160
const PHOTO_SMALL = 1440
type PhotoSide = typeof PHOTO_LARGE | typeof PHOTO_SMALL
/** How many of the large ones a phone keeps decoded: 14 MB each for a 4:3 photo. */
const LARGE_PHOTOS = 10

/** Device class heuristics: phones get fewer decoders and smaller caches. */
function deviceBudget(): {
  decoders: number
  elementDecoders: number
  audioBytes: number
  imageBytes: number
  small: boolean
  touch: boolean
} {
  const nav = globalThis.navigator as Navigator & { deviceMemory?: number }
  const mem = nav?.deviceMemory ?? 8
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  const small = mem <= 4 || coarse
  return {
    decoders: small ? 4 : 8,
    elementDecoders: small ? 2 : 4,
    audioBytes: (small ? 48 : 128) * 1024 * 1024,
    imageBytes: (small ? 160 : 384) * 1024 * 1024,
    small,
    touch: coarse,
  }
}

const asLayerSource = (src: PixelSource, asset?: Asset): LayerSource | undefined =>
  src.info && trueShape(src.info, asset)

/** Whether anything would be drawn by the text layer (text clips or captions). */
export const projectHasText = (p: Project): boolean =>
  (p.captions?.enabled !== false && (p.captions?.words.length ?? 0) > 0) ||
  p.tracks.some((t) => t.kind === 'text' && !t.hidden && t.clips.length > 0)

/** A video or a song whose light version is not made yet (it will be: pending/processing). */
const proxyPending = (a: Asset): boolean =>
  (a.kind === 'video' || a.kind === 'audio') && (a.proxy === 'pending' || a.proxy === 'processing')

/** A decoder can have dimensions long before its first usable frame. */
const isFrameAt = (src: PixelSource, t: number): boolean => {
  const frame = src.info && src.frame(t)
  return (
    !!frame &&
    (src.kind === 'image' || frame.exact || Math.abs(frame.timestamp - t) <= MAX_VIDEO_DRIFT_US)
  )
}

type PictureStatus = 'loading' | 'unavailable' | 'poster' | undefined

class Engine implements PreviewEngine {
  readonly #canvas: HTMLCanvasElement
  readonly #opts: PreviewEngineOptions
  readonly #gl: WebGL2RenderingContext
  #comp: Compositor | undefined
  #luts: LutStore | undefined
  /**
   * libass text layer, created on the first project that has text or captions: JASSUB's
   * worker, ~2 MB WASM and default font (≈ 1 MB over the wire, 15–30 MB of memory) are not
   * loaded for footage-only edits.
   */
  #text: TextLayer | undefined
  /**
   * "Behind subject" text, only for projects that use it. Stacked as in the export: picture,
   * this text, the cut-out subject (`#subject`), then all other text.
   */
  #behindText: TextLayer | undefined
  #subject: CanvasRenderingContext2D | undefined
  #subjectPixels: ImageData | undefined
  #subjectShown = false
  #textLoading: Promise<void> | undefined
  #textUnavailable = false
  readonly #audio: AudioEngine | undefined
  #overlayToken = 0
  readonly #files: MediaFiles
  readonly #images: ImageCache
  readonly #small: boolean
  #photoSide: PhotoSide = PHOTO_LARGE
  readonly #touch: boolean
  readonly #pool: SourcePool
  /** Subject mattes (AI background), one decoder per clip like `#pool`. */
  readonly #mattes: SourcePool
  /** Background images (`image` mode) by URL. */
  readonly #bgImages = new Map<string, ImageSource>()
  readonly #mediaStats = createMediaStats()
  readonly #clock = new PlaybackClock()
  readonly #quality = new AdaptiveQuality()
  readonly #listeners = new Map<PreviewEvent, Set<(t: Us) => void>>()
  readonly #useWebCodecs: boolean
  readonly #layerCtx: LayerContext
  // model
  #project: Project | undefined
  #behindClips: readonly Clip[] = []
  #mainIds: ReadonlySet<string> = new Set()
  #assets: Readonly<Record<string, Asset>> = {}
  #index: TimelineIndex | undefined
  #cover: CoverIndex | undefined
  #retryTimer: ReturnType<typeof setTimeout> | undefined
  #retries = 0
  #retriedAt = 0
  #solo = new Set<string>()
  // frame state (reused, never reallocated per frame)
  readonly #plan = createFramePlan()
  readonly #collect: Slot[] = []
  readonly #needed: VisualClip[] = []
  readonly #matted: VisualClip[] = []
  readonly #draws: LayerDraw[] = []
  #drawCount = 0
  readonly #fill = createLayerDraw()
  #time = 0
  #playing = false
  #waiting = false
  #starved = 0
  #raf = 0
  #lastFrameAt = 0
  #nextPaint = 0
  #hidden = false
  #audioClockCheckAt = 0
  #audioClockTime = 0
  #audioClockFallback = false
  /** Sound around the playhead is fetched once its picture is there. */
  #soundDue = false
  /** Play was just asked for: once the picture is there, wait until then for the sound too. */
  #soundUntil: number | undefined
  /** Something of this project's footage has been drawn: posters no longer stand in. */
  #pictured = false
  #standIn = false
  readonly #posters = new Map<string, ImageSource>()
  #complete = false
  #picturePending = false
  #pictureUnavailable = false
  #soundUnavailable = false
  #waitingFor: 'picture' | 'sound' = 'picture'
  /** When the hold for the sound began. */
  /** Waiting for the sound alone, with the picture there: nothing to draw meanwhile. */
  #holding = false
  /** How long it has been waited for, and when that was last looked at. */
  #soundWaited = 0
  #soundSeen: number | undefined
  /** A previewed song on its way through the decoder. */
  #overlayLoading = false
  #dirty = true
  #lost = false
  #destroyed = false
  #assTimer: ReturnType<typeof setTimeout> | undefined
  #recheckTimer: ReturnType<typeof setTimeout> | undefined
  #sourceUrls = new Map<string, string>()
  readonly stats: PreviewStats

  constructor(canvas: HTMLCanvasElement, opts: PreviewEngineOptions) {
    this.#canvas = canvas
    this.#opts = opts
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      // The last frame remains visible when playback waits for a source or an edit.
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
      desynchronized: true,
    })
    if (!gl) throw new GlError('WebGL2 is not available')
    this.#gl = gl
    // The box is 9:16 and so is the backing store, each rounded to whole pixels on its own:
    // 'contain' would leave a black hairline down one side of the picture.
    canvas.style.objectFit = 'fill'
    canvas.addEventListener('webglcontextlost', this.#onLost)
    canvas.addEventListener('webglcontextrestored', this.#onRestored)
    this.#initGl()
    const budget = deviceBudget()
    const open = opts.openMedia ?? ((url: string) => new HttpByteSource(url))
    this.#files = new MediaFiles(open)
    this.#images = new ImageCache(budget.imageBytes)
    this.#small = budget.small
    this.#touch = budget.touch
    this.#images.onLoad = this.#wake
    this.#mediaStats.wake = this.#wake
    this.#useWebCodecs =
      opts.decoder === 'element' ? false : opts.decoder === 'webcodecs' || hasWebCodecs()
    this.#pool = new SourcePool(
      (clip, prev) => this.#openSource(clip, prev),
      this.#useWebCodecs ? budget.decoders : budget.elementDecoders,
    )
    // mattes are small gray proxies: half the decoder budget is plenty
    this.#mattes = new SourcePool(
      (clip, prev) => this.#openMatte(clip, prev),
      Math.max(2, (this.#useWebCodecs ? budget.decoders : budget.elementDecoders) >> 1),
    )
    this.#layerCtx = { resolveEffect: opts.resolveEffect, resolveAnimation: opts.resolveAnimation }
    if (typeof AudioContext !== 'undefined') {
      this.#audio = new AudioEngine({
        files: this.#files,
        urlOf: (id) => this.#assetUrl(id),
        cacheBytes: budget.audioBytes,
      })
      this.#audio.onUnlock = () => {
        if (this.#playing && !this.#waiting) this.#startClock(this.#time)
      }
      // Pause like any video app; running on in silence would lose the user's place.
      this.#audio.onInterrupted = () => this.pause()
    }
    if (this.#touch) {
      this.#hidden = canvas.ownerDocument.hidden
      canvas.ownerDocument.addEventListener('visibilitychange', this.#visibility)
      canvas.ownerDocument.defaultView?.addEventListener('pagehide', this.#hide)
      canvas.ownerDocument.defaultView?.addEventListener('pageshow', this.#visibility)
      this.#audio?.idle(this.#hidden)
    }
    this.stats = {
      fps: 0,
      frameMs: 0,
      renderWidth: 0,
      renderHeight: 0,
      qualityLevel: 0,
      framesComposited: 0,
      inexactFrames: 0,
      frameExact: false,
      framesDecoded: 0,
      decoderResets: 0,
      activeDecoders: 0,
      bytesFetched: 0,
      textureUploads: 0,
      drawCalls: 0,
      gpuBytes: 0,
      audioDecodedBytes: 0,
      imageBytes: 0,
      waiting: false,
      decoder: this.#useWebCodecs ? 'webcodecs' : 'element',
      time: 0,
    }
    ;(globalThis as { __rfPreviewStats?: PreviewStats }).__rfPreviewStats = this.stats
  }

  #initGl(): void {
    this.#comp = new Compositor(this.#gl)
    this.#luts = new LutStore(this.#gl, (ref) => this.#opts.resolveLut?.(ref))
    this.#luts.onLoad = () => this.#invalidate()
  }

  readonly #onLost = (e: Event): void => {
    e.preventDefault() // allow restoration
    this.#lost = true
    this.#pictured = false
    this.#complete = false
    this.stats.frameExact = false
    if (this.#playing) this.#buffer()
    this.#comp = undefined
    this.#luts = undefined
  }

  readonly #onRestored = (): void => {
    this.#lost = false
    this.#initGl()
    this.#invalidate()
  }

  /* ------------------------------------------------------------------ model */

  /**
   * URL to decode an asset from: the proxy once ready. While a video's proxy is still being
   * made there is none — streaming the (often 4K, ~60 Mb/s) original to a phone on mobile
   * data would cost far more than waiting; visuals show the poster meanwhile
   * ({@link #posterOf}) and switch over when the 'asset' event marks the proxy ready. A song
   * just added is the same: its original (8 MB and more) has to be loaded whole before the
   * first sound, its light version is there in seconds and plays after 200 kB.
   */
  #assetUrl(assetId: string): string | undefined {
    const a = this.#assets[assetId]
    if (!a) return undefined
    if (a.kind === 'audio') {
      const pieces = this.#opts.soundUrl(a.id)
      // Its light version came while it was playing: it goes on as it is.
      if (this.#audio?.holds(pieces)) return pieces
      // Never the original of a long sound: a phone would have to decode all of it.
      if (proxyPending(a) || (a.proxy !== 'ready' && (a.duration ?? 0) > AUDIO_PROXY_MIN))
        return pieces
    }
    if (proxyPending(a)) return undefined
    return this.#opts.mediaUrl(a.id, a.proxy === 'ready' ? 'proxy' : 'original')
  }

  /**
   * Poster stand-in for a video whose proxy is pending. The host publishes the poster early
   * in its thumbnails job and re-sends the asset then; a request made before that fails
   * quietly and is retried on that asset event.
   */
  #posterOf(assetId: string): string | undefined {
    const a = this.#assets[assetId]
    if (!a || !proxyPending(a) || !a.hasVideo || a.thumbnails === 'failed') return undefined
    return this.#opts.posterUrl?.(a.id)
  }

  /**
   * A photo in its true colours, as large as the preview can use: browsers differ in reading
   * HEIF and colour profiles, and an original of 5 MB takes a phone longer than the shot lasts.
   */
  #photoOf(asset: Asset | undefined): string | undefined {
    if (asset?.kind !== 'image' || asset.paper || !this.#opts.photoUrl) return undefined
    return this.#opts.photoUrl(asset.id, this.#photoSide)
  }

  /** The size all photos of this reel are shown in: as large as they fit in memory together. */
  #photoSideOf(p: Project): PhotoSide {
    if (!this.#small) return PHOTO_LARGE
    const photos = new Set(
      p.tracks.flatMap((t) =>
        t.clips.flatMap((c) => (c.type === 'image' && c.assetId ? [c.assetId] : [])),
      ),
    )
    return photos.size <= LARGE_PHOTOS ? PHOTO_LARGE : PHOTO_SMALL
  }

  /** Overlay videos may be skipped while their proxy is pending. */
  #waitingForProxy(clip: VisualClip): boolean {
    if (clip.type === 'sticker') return false
    const a = this.#assets[clip.assetId]
    return !!a && proxyPending(a)
  }

  #clipUrl(clip: VisualClip): string | undefined {
    if (clip.type === 'sticker') {
      if (clip.assetId) return this.#assetUrl(clip.assetId)
      return clip.ref ? this.#opts.resolveSticker?.(clip.ref) : undefined
    }
    return this.#assetUrl(clip.assetId)
  }

  #openSource(clip: VisualClip, previous: PixelSource | undefined): PixelSource | null {
    const key = poolKey(clip)
    const asset = clip.type === 'sticker' ? undefined : this.#assets[clip.assetId]
    const photo = this.#photoOf(asset)
    if (photo && !previous) {
      this.#sourceUrls.set(key, photo)
      return new ImageSource(photo, this.#images)
    }
    // Where it cannot be had, the original is tried.
    const photoFallback = !!photo && this.#sourceUrls.get(key) === photo
    const poster = clip.type === 'sticker' ? undefined : this.#posterOf(clip.assetId)
    if (poster) {
      this.#sourceUrls.set(key, poster)
      return previous ? null : new ImageSource(poster, this.#images)
    }
    const url = this.#clipUrl(clip)
    if (!url) return null
    this.#sourceUrls.set(key, url)
    if (clip.type !== 'video' || asset?.kind === 'image') {
      const { width, height } = asset?.kind === 'image' ? asset : {}
      const size = width && height ? { width, height } : undefined
      return previous && !photoFallback ? null : new ImageSource(url, this.#images, size)
    }
    if (previous?.kind === 'element') return null
    if (previous || !this.#useWebCodecs) return new ElementSource(url, this.#mediaStats)
    return new WebCodecsSource(this.#files.open(url), this.#mediaStats)
  }

  /** Preview mask URL of a clip's matte when its AI background applies, else undefined. */
  #matteUrl(clip: VisualClip): string | undefined {
    if (clip.type === 'sticker' || !this.#opts.matteUrl) return undefined
    const bg = clip.background
    if ((!bg || bg.mode === 'keep') && !this.#underBehindText(clip)) return undefined
    const m = this.#assets[clip.assetId]?.matte
    if (m?.status !== 'ready') return undefined
    return this.#opts.matteUrl(clip.assetId, m.version)
  }

  /** True when a main clip plays under text that goes behind its subject. */
  #underBehindText(clip: VisualClip | null): boolean {
    if (!clip || this.#behindClips.length === 0 || !this.#mainIds.has(clip.id)) return false
    const end = clip.start + clip.duration
    return this.#behindClips.some((c) => c.start < end && c.start + c.duration > clip.start)
  }

  #openMatte(clip: VisualClip, previous: PixelSource | undefined): PixelSource | null {
    const url = this.#matteUrl(clip)
    if (!url) return null
    const asset = clip.type === 'sticker' ? undefined : this.#assets[clip.assetId]
    if (clip.type !== 'video' || asset?.kind === 'image')
      return previous ? null : new ImageSource(url, this.#images)
    if (previous?.kind === 'element') return null
    if (previous || !this.#useWebCodecs) return new ElementSource(url, this.#mediaStats)
    return new WebCodecsSource(this.#files.open(url), this.#mediaStats)
  }

  #bgImage(assetId: string | undefined): ImageSource | undefined {
    const url = assetId ? this.#assetUrl(assetId) : undefined
    if (!url) return undefined
    let s = this.#bgImages.get(url)
    if (!s) {
      s = new ImageSource(url, this.#images)
      this.#bgImages.set(url, s)
    }
    return s
  }

  setProject(p: Project, assets: Readonly<Record<string, Asset>>): void {
    const prev = this.#project
    const assetsChanged = assets !== this.#assets
    if (prev?.id !== p.id) {
      this.#pictured = false
      this.#posters.clear()
    }
    this.#project = p
    this.#assets = assets
    const tracksChanged = !prev || prev.tracks !== p.tracks || prev.captions !== p.captions
    if (tracksChanged) {
      this.#index = new TimelineIndex(p)
      this.#behindClips = p.tracks.flatMap((t) =>
        t.kind === 'text' && !t.hidden
          ? t.clips.filter((c) => c.type === 'text' && c.behindSubject)
          : [],
      )
      this.#mainIds = new Set(
        p.tracks.flatMap((t) => (t.kind === 'main' ? t.clips.map((c) => c.id) : [])),
      )
    }
    if (tracksChanged || assetsChanged) {
      this.#cover = new CoverIndex(p, assets)
      this.#rebuildVoices()
    }
    const side = this.#photoSideOf(p)
    const sideChanged = side !== this.#photoSide
    this.#photoSide = side
    if (assetsChanged || sideChanged) {
      // a proxy finishing changes the URL a clip should decode from: reopen those sources
      for (const [key, url] of this.#sourceUrls) {
        const assetId = key.slice(key.indexOf('|') + 1)
        const now = this.#assets[assetId]
          ? (this.#photoOf(this.#assets[assetId]) ??
            this.#posterOf(assetId) ??
            this.#assetUrl(assetId))
          : url
        if (now !== url) {
          this.#pool.close(key)
          this.#sourceUrls.delete(key)
        }
      }
      // clips that failed for lack of an asset (the project loaded first) get a fresh try
      this.#pool.retryFailed()
      // a new or rebuilt matte (version in the URL): reopen the mask decoders
      this.#mattes.closeAll()
      this.#mattes.retryFailed()
      const urls = new Set<string>()
      for (const id of Object.keys(assets)) {
        const u = this.#assetUrl(id)
        if (u) urls.add(u)
      }
      this.#files.retain(urls)
    }
    const textChanged =
      !prev ||
      prev.captions !== p.captions ||
      prev.settings !== p.settings ||
      prev.tracks.length !== p.tracks.length ||
      p.tracks.some((t, i) => t.kind === 'text' && t !== prev.tracks[i])
    if (textChanged) this.#scheduleAss()
    if (this.#time > this.duration) this.#time = this.duration
    this.#invalidate()
  }

  #rebuildVoices(): void {
    if (!this.#audio || !this.#project || !this.#index) return
    let voices = collectVoices(this.#project, this.#index.layout, this.#assets, {
      solo: this.#solo,
    })
    // A previewed trending sound replaces the music bed (voices and effects stay).
    if (this.#audio.hasOverlay) {
      const music = new Set<string>()
      for (const t of this.#project.tracks)
        for (const c of t.clips) if (c.type === 'audio' && c.role === 'music') music.add(c.id)
      voices = voices.filter((v) => !music.has(v.clipId))
    }
    this.#audio.setVoices(voices)
  }

  async setSoundPreview(audio: ArrayBuffer | undefined): Promise<void> {
    if (!this.#audio) {
      if (audio) throw new Error('Audio preview is unavailable in this browser')
      return
    }
    const token = ++this.#overlayToken
    // Decoding detaches its input: decode a copy so the caller keeps the bytes.
    this.#overlayLoading = !!audio
    const buffer = await (audio && this.#audio.decode(audio.slice(0)))?.finally(() => {
      if (token === this.#overlayToken) this.#overlayLoading = false
    })
    if (token !== this.#overlayToken) return
    this.#audio.setOverlay(buffer)
    this.#rebuildVoices()
  }

  primeSound(): void {
    this.#audio?.prime()
  }

  setSolo(trackIds: readonly string[]): void {
    this.#solo = new Set(trackIds)
    this.#rebuildVoices()
  }

  /** Load and create the text layer (once), then show the current project's text. */
  #ensureText(): void {
    if (this.#textLoading || this.#textUnavailable || this.#destroyed) return
    this.#textLoading = import('./text/textLayer.ts').then(
      ({ TextLayer }) => {
        this.#textLoading = undefined
        if (this.#destroyed) return
        try {
          const opts = { fonts: this.#opts.fonts, ...this.#opts.jassub }
          this.#text ??= new TextLayer(this.#canvas, opts)
          if (this.#behindClips.length > 0 && !this.#behindText) {
            this.#behindText = new TextLayer(this.#canvas, opts)
            const c = document.createElement('canvas')
            c.className = 'rf-preview-subject'
            c.setAttribute('aria-hidden', 'true')
            this.#behindText.canvas.insertAdjacentElement('afterend', c)
            this.#subject = c.getContext('2d') ?? undefined
          }
        } catch {
          // no Worker/WASM/OffscreenCanvas: video still previews, text is unavailable
          this.#textUnavailable = true
          return
        }
        this.#scheduleAss()
        this.#invalidate()
      },
      () => {
        // chunk failed to load (offline before it was cached): retry on the next text edit
        this.#textLoading = undefined
      },
    )
  }

  #scheduleAss(): void {
    if (this.#project && projectHasText(this.#project))
      if (!this.#text || (this.#behindClips.length > 0 && !this.#behindText)) this.#ensureText()
    if (!this.#text) return
    clearTimeout(this.#assTimer)
    this.#assTimer = setTimeout(() => {
      const p = this.#project
      if (!p || this.#destroyed) return
      try {
        const resolveAnimation = (ref: string) => this.#opts.resolveAnimation?.(ref)
        const split = this.#behindText !== undefined
        this.#text?.setContent(buildAss(p, { resolveAnimation, layer: split ? 'front' : 'all' }))
        this.#behindText?.setContent(buildAss(p, { resolveAnimation, layer: 'behind' }))
      } catch {
        // keep showing the previous text until the model is valid again
      }
    }, ASS_DEBOUNCE_MS)
  }

  get duration(): Us {
    return this.#index?.duration ?? 0
  }

  /* ------------------------------------------------------------------ transport */

  get playing(): boolean {
    return this.#playing
  }

  get time(): Us {
    return this.#time
  }

  on(event: PreviewEvent, cb: (t: Us) => void): () => void {
    let set = this.#listeners.get(event)
    if (!set) {
      set = new Set()
      this.#listeners.set(event, set)
    }
    set.add(cb)
    return () => set.delete(cb)
  }

  #emit(event: PreviewEvent): void {
    const set = this.#listeners.get(event)
    if (set) for (const cb of set) cb(this.#time)
  }

  seek(t: Us): void {
    const tt = Math.max(0, Math.min(Math.round(t), this.duration))
    this.#time = tt
    this.#clock.seek(tt, performance.now())
    this.stats.waiting = false
    if (this.#playing) this.#startWhenReady()
    this.#soundDue = true
    this.#emit('time')
    if (this.#playing && this.#lost) this.#buffer()
    this.#invalidate()
  }

  resize(): void {
    this.#invalidate()
  }

  // Pause at the last displayed frame. Returning from another app must not
  // jump the playhead, restart music, or hold a timer while Safari is hidden.
  readonly #hide = (): void => {
    if (this.#hidden) return
    this.#hidden = true
    this.pause()
    this.#audio?.idle(true)
    // Muted video elements can decode on their own clock even without rAF.
    // Release them here, then reopen the visible clips on the first paint back.
    this.#pool.closeAll()
    this.#mattes.closeAll()
    cancelAnimationFrame(this.#raf)
    this.#raf = 0
    clearTimeout(this.#recheckTimer)
    this.#recheckTimer = undefined
    this.#lastFrameAt = 0
  }

  readonly #visibility = (): void => {
    if (this.#canvas.ownerDocument.hidden) this.#hide()
    else if (this.#hidden) {
      this.#hidden = false
      this.#invalidate()
    }
  }

  play(): void {
    if (this.#playing) return
    if (this.#hidden) {
      this.#emit('pause')
      return
    }
    // Synchronously, in the tap: iPhones start sound only from there.
    if (this.#touch) this.#audio?.wake()
    else this.#audio?.prime()
    this.#soundUntil = Number.POSITIVE_INFINITY
    this.#soundWaited = 0
    this.#soundSeen = undefined
    this.#audio?.retryLost()
    this.#retries = 0
    if (this.#pictureUnavailable) this.#retryPictures()
    if (this.#time >= this.duration) this.#time = 0
    this.#playing = true
    this.#startWhenReady()
    this.#emit('play')
    if (this.#lost) this.#buffer()
    this.#invalidate()
  }

  /** The computer can be reached again: ask for what did not get here meanwhile. */
  retryLost(): void {
    this.#audio?.retryLost()
    this.#retries = 0
    this.#retryPictures()
  }

  /** Also the small version of a photo whose original was tried in its place. */
  #retryPictures(): void {
    clearTimeout(this.#retryTimer)
    this.#retryTimer = undefined
    this.#images.retryFailed()
    this.#pool.retryFailed()
    this.#invalidate()
  }

  /**
   * Asks again for pictures that failed, those of the next cuts too: after a second, then after
   * twice as long each time. A file that is not there is left alone after a minute, until Play.
   */
  #retryLater(): void {
    if (this.#retryTimer !== undefined) return
    const now = performance.now()
    if (this.#pool.failedCount + this.#images.failedCount === 0) {
      // They came, and nothing has failed since.
      if (this.#retries && now - this.#retriedAt > RETRY_MS * 2 ** RETRIES) this.#retries = 0
      return
    }
    if (this.#retries >= RETRIES) return
    this.#retryTimer = setTimeout(
      () => {
        this.#retries++
        this.#retriedAt = performance.now()
        this.#retryPictures()
      },
      RETRY_MS * 2 ** this.#retries,
    )
  }

  pause(): void {
    if (!this.#playing) return
    this.#playing = false
    this.#waiting = false
    this.stats.waiting = false
    this.#soundUntil = undefined
    this.#clock.stop()
    this.#audio?.stop()
    if (this.#touch && !this.#hidden) this.#audio?.idle()
    this.#emit('time')
    this.#emit('pause')
    this.#invalidate()
  }

  /**
   * Run the clock only once the frame at the current time is composited exactly. Starting
   * while a seek is still decoding would advance time past frames that are not there yet,
   * starve for {@link STALL_FRAMES} and resume late; holding (silently — this is not a
   * 'waiting' stall) costs at most the seek latency and keeps picture and sound together.
   */
  #startWhenReady(): void {
    this.#clock.stop()
    this.#audio?.stop()
    this.#waiting = true
    this.#holding = false
    this.#starved = 0
  }

  #buffer(on: 'picture' | 'sound' = 'picture'): void {
    if (!this.#waiting) this.#startWhenReady()
    if (!this.stats.waiting || this.#waitingFor !== on) {
      this.stats.waiting = true
      this.#waitingFor = on
      this.#emit('waiting')
    }
  }

  #holdForSound(): boolean {
    if (this.#soundUntil === undefined) return false
    const now = performance.now()
    // A page that stood still (another app in front, a busy phone) gave the song no chance.
    this.#soundWaited += Math.min(FRAME_GAP_MS, now - (this.#soundSeen ?? now))
    this.#soundSeen = now
    const lost = this.#audio?.lost(this.#time) ?? false
    const on =
      this.#overlayLoading || (!lost && this.#audio?.songMissing(this.#time + DRY_AHEAD_US))
        ? 'sound'
        : this.#audio?.starting(this.#time)
    if (on === 'sound') {
      if (this.#soundWaited < SOUND_LOAD_MS) {
        if (this.#soundWaited > SAY_WAIT_MS) this.#buffer('sound')
        return true
      }
      return this.#withoutSound()
    }
    if (lost) return this.#withoutSound()
    this.#soundUntil = Math.min(this.#soundUntil, now + SOUND_HOLD_MS)
    if (now < this.#soundUntil && on) {
      if (this.#soundWaited > SAY_DEVICE_MS) this.#buffer('sound')
      return true
    }
    this.#soundUntil = undefined
    this.#sayUnavailable(false)
    return false
  }

  /** The first time playback stops and says so; asked again it goes on in silence. */
  #withoutSound(): boolean {
    this.#soundUntil = undefined
    if (this.#soundUnavailable) return false
    this.#sayUnavailable(true)
    this.pause()
    return true
  }

  #sayUnavailable(on: boolean): void {
    if (on === this.#soundUnavailable) return
    this.#soundUnavailable = on
    this.#emit('sound-status')
  }

  /** The song is about to run dry in the middle: wait for it with the picture. */
  #songMissing(): boolean {
    const audio = this.#audio
    if (!audio?.ticking || this.#audioClockFallback || this.#soundUnavailable) return false
    return audio.songMissing(this.#time) || audio.songMissing(this.#time + DRY_AHEAD_US)
  }

  #startClock(t: number): void {
    const audio = this.#audio
    if (audio?.running && !audio.ticking) {
      // The device is still starting: the picture goes ahead and the sound joins it.
      audio.stop()
      this.#audioClockCheckAt = 0
      this.#audioClockTime = 0
      this.#audioClockFallback = true
      this.#clock.start(t, performance.now())
      return
    }
    const anchor = audio?.play(t)
    const now = performance.now()
    this.#audioClockCheckAt = now + AUDIO_CLOCK_CHECK_MS
    this.#audioClockTime = audio?.ctx?.currentTime ?? 0
    this.#audioClockFallback = false
    this.#clock.start(t, now, anchor)
  }

  #audioMaster(now: number): number | undefined {
    const audio = this.#audio
    const ctx = audio?.ctx
    if (!audio || !ctx) return
    const current = ctx.currentTime
    if (this.#audioClockFallback) {
      // A new device counts from zero again.
      if (current < this.#audioClockTime) this.#audioClockTime = 0
      if (now >= this.#audioClockCheckAt && current > this.#audioClockTime)
        this.#startClock(this.#time)
      return
    }
    const anchor = audio.anchor
    if (!anchor) return
    const master = audioOutputTime(ctx, now)
    if (now < this.#audioClockCheckAt) return master
    this.#audioClockCheckAt = now + AUDIO_CLOCK_CHECK_MS
    const stalled =
      current <= this.#audioClockTime ||
      (this.#time === anchor.t && (master === undefined || master < anchor.ctxTime))
    this.#audioClockTime = current
    if (stalled) {
      audio.stop()
      this.#audioClockFallback = true
      this.#clock.start(this.#time, now)
      return
    }
    return master
  }

  get soundUnavailable(): boolean {
    return this.#soundUnavailable
  }

  get waitingFor(): 'picture' | 'sound' {
    return this.#waitingFor
  }

  get pictureUnavailable(): boolean {
    return this.#pictureUnavailable
  }

  setQuality(q: QualityMode): void {
    this.#quality.setMode(q)
    this.#invalidate()
  }

  /* ------------------------------------------------------------------ frame loop */

  #invalidate(): void {
    this.#dirty = true
    if (!this.#raf && !this.#destroyed && !this.#lost && !this.#hidden)
      this.#raf = requestAnimationFrame(this.#frame)
  }

  /** A source made progress: re-render if playback is paused or buffering. */
  readonly #wake = (): void => {
    if ((!this.#playing || this.#waiting) && !this.#complete) this.#invalidate()
  }

  readonly #frame = (now: number): void => {
    this.#raf = 0
    if (this.#destroyed || this.#lost || this.#hidden) return
    // Match the project cadence on touch screens. A 30 fps edit on a 120 Hz
    // display only needs a quarter of the composites. Seeks and edits bypass
    // the deadline. Advance from the previous deadline to avoid refresh jitter.
    if (this.#touch && this.#playing) {
      const interval = 1000 / (this.#project?.settings.fps ?? 30)
      if (!this.#waiting && !this.#dirty && now + 0.5 < this.#nextPaint) {
        this.#raf = requestAnimationFrame(this.#frame)
        return
      }
      const reset = this.#dirty || this.#waiting || now - this.#nextPaint >= interval
      this.#nextPaint = (reset ? now : this.#nextPaint) + interval
    }
    const dt = this.#lastFrameAt ? now - this.#lastFrameAt : 0
    this.#lastFrameAt = now
    if (this.#playing && !this.#waiting) {
      const master = this.#audioMaster(now)
      const t = this.#clock.tick(now, master)
      this.#time = Math.min(t, this.duration)
      this.#emit('time')
    }
    // Drawing the same frame over and over keeps a slow device from reading the song.
    const still = this.#playing && this.#waiting && this.#holding && !this.#dirty
    if (!still && !this.#lost && this.#comp) {
      const t0 = performance.now()
      this.#render(this.#time)
      if (this.#playing && this.#picturePending) {
        if (this.#pictureUnavailable) this.pause()
        else this.#buffer()
      }
      const cost = performance.now() - t0
      this.#updateStats(cost, dt)
    }
    if (this.#soundDue && this.#complete) {
      this.#soundDue = false
      this.#audio?.prefetch(this.#time)
    }
    if (this.#playing) {
      if (this.#waiting) {
        this.#holding = this.#complete && this.#holdForSound()
        if (this.#complete && !this.#holding) {
          this.#waiting = false
          this.stats.waiting = false
          this.#starved = 0
          this.#startClock(this.#time)
          this.#emit('time')
        }
      } else if (!this.#complete) {
        if (++this.#starved >= STALL_FRAMES) {
          // decoders cannot keep up (network / seek): hold picture AND sound together
          this.#buffer()
        }
      } else if (this.#songMissing()) {
        // Said only when it takes a while (`#holdForSound`).
        this.#startWhenReady()
        this.#soundUntil = Number.POSITIVE_INFINITY
        this.#soundWaited = 0
        this.#soundSeen = undefined
        this.#holding = true // the picture is complete: nothing else would look again
      } else {
        this.#starved = 0
      }
      if (this.#time >= this.duration && !this.#waiting) {
        this.#playing = false
        this.#clock.stop()
        this.#audio?.stop()
        if (this.#touch) this.#audio?.idle()
        this.#emit('pause')
        this.#emit('ended')
      }
    }
    // A frame waiting for pixels wakes on source progress, with a slow safety re-check.
    clearTimeout(this.#recheckTimer)
    this.#recheckTimer = undefined
    if (!this.#raf && ((this.#playing && (!this.#waiting || this.#holding)) || this.#dirty))
      this.#raf = requestAnimationFrame(this.#frame)
    else if (!this.#raf && !this.#complete && !this.#pictureUnavailable)
      this.#recheckTimer = setTimeout(() => this.#invalidate(), PAUSED_RECHECK_MS)
  }

  #updateStats(cost: number, dt: number): void {
    const s = this.stats
    s.frameMs = s.frameMs === 0 ? cost : s.frameMs * 0.9 + cost * 0.1
    if (dt > 0) s.fps = s.fps === 0 ? 1000 / dt : s.fps * 0.9 + (1000 / dt) * 0.1
    // the browser missing vsync while playing means the GPU is the bottleneck: count it
    const expected = this.#touch ? 1000 / (this.#project?.settings.fps ?? 30) : 1000 / 60
    const overloaded = this.#playing && !this.#waiting && dt > expected * 1.5
    if (this.#quality.record(overloaded ? Math.max(cost, 1000 / 40) : cost)) this.#dirty = true
    const m = this.#mediaStats
    s.framesDecoded = m.framesDecoded
    s.decoderResets = m.decoderResets
    s.activeDecoders = m.activeDecoders
    s.bytesFetched = m.bytesFetched
    s.qualityLevel = this.#quality.level
    s.gpuBytes = this.#comp?.gpuBytes ?? 0
    s.audioDecodedBytes = this.#audio?.decodedBytes ?? 0
    s.imageBytes = this.#images.bytes
    s.time = this.#time
  }

  /** Keep the display canvas stable while adaptive quality changes the render target. */
  #size(): [number, number] {
    const c = this.#canvas
    const dpr = globalThis.devicePixelRatio || 1
    const cssWidth = c.clientWidth || 540
    const cssHeight = c.clientHeight || 960
    // Resizing a live WebGL canvas can leave a black surface in WebKit even
    // when readPixels returns the right frame. Keep a stable phone surface,
    // and adjust only the internal render resolution as the layout changes.
    const { width, height } = this.#touch
      ? { width: CANVAS_W, height: CANVAS_H }
      : this.#quality.renderSize(cssWidth, cssHeight, dpr, 'high')
    if (c.width !== width || c.height !== height) {
      c.width = width
      c.height = height
    }
    const render = this.#quality.renderSize(Math.min(cssWidth, width / dpr), cssHeight, dpr)
    return [render.width, render.height]
  }

  #nextDraw(): LayerDraw {
    let d = this.#draws[this.#drawCount]
    if (!d) {
      d = createLayerDraw()
      this.#draws.push(d)
    }
    this.#drawCount++
    return d
  }

  /** Compose the frame at t. Sets #complete when every visible source had exact pixels. */
  #render(t: number): void {
    const comp = this.#comp!
    const index = this.#index
    const p = this.#project
    // Clip spans are end-exclusive. Keep the last frame visible when playback finishes.
    const frameTime = Math.min(t, Math.max(0, this.duration - 1))
    this.#dirty = false
    this.#complete = true
    this.#drawCount = 0
    const plan = index?.resolve(frameTime, this.#plan)
    const cover = plan ? this.#coverOf(plan) : -1
    if (index && plan) this.#updatePool(frameTime, index, cover)
    // Both sides of a transition must be ready before replacing the presented picture, or what
    // lies over both.
    const under = cover < 0 ? undefined : plan!.overlays[cover]
    const a = plan ? this.#pictureStatus(under ?? plan.mainA) : undefined
    const b = plan?.transition && !under ? this.#pictureStatus(plan.mainB) : undefined
    const unavailable = a === 'unavailable' || b === 'unavailable'
    if (unavailable !== this.#pictureUnavailable) {
      this.#pictureUnavailable = unavailable
      this.#emit('picture-status')
    }
    this.#picturePending = unavailable || a === 'loading' || b === 'loading'
    this.#standIn =
      !this.#pictured &&
      this.#picturePending &&
      this.#canStandIn(a, plan!.mainA) &&
      this.#canStandIn(b, plan!.mainB)
    if (this.#picturePending && !this.#standIn) {
      this.#complete = false
      this.stats.frameExact = false
      return
    }
    if (!this.#standIn && plan?.mainA.clip) {
      this.#pictured = true
      this.#posters.clear()
    }
    const [w, h] = this.#size()
    comp.begin(w, h)
    const bg = hexToRgb(p?.settings.background ?? '#000000')
    if (!plan || !p) {
      comp.clear('acc', bg[0], bg[1], bg[2])
      comp.present()
      return
    }
    const fill = p.settings.backgroundBlur
    // Nothing below a picture that fills the canvas can be seen. (A reel just opened shows the
    // poster of the main picture until that one is here.)
    const covered = !!under && a === undefined
    if (covered) comp.clear('acc', bg[0], bg[1], bg[2])
    else if (plan.transition && plan.mainB.clip) {
      this.#mainFrame('a', plan.mainA, plan.overlays, plan.overlaysBelowMain, bg, fill, frameTime)
      this.#mainFrame('b', plan.mainB, plan.overlays, plan.overlaysBelowMain, bg, fill, frameTime)
      comp.transition(TRANSITION_ID[plan.transition], 1 - plan.progress)
    } else {
      this.#mainFrame('acc', plan.mainA, plan.overlays, plan.overlaysBelowMain, bg, fill, frameTime)
    }
    for (let i = covered ? cover : plan.overlaysBelowMain; i < plan.overlayCount; i++)
      this.#layer('acc', plan.overlays[i]!, frameTime)
    const bar = letterboxBar(p.settings.letterbox)
    if (bar > 0) comp.bars('acc', bar / 1920)
    comp.present()
    this.#behindText?.render(frameTime)
    this.#drawSubject(
      frameTime,
      plan.mainA,
      plan.transition ? plan.mainB : undefined,
      plan.progress,
    )
    this.#text?.render(frameTime)
    // A poster is useful immediately on import, but advancing the clock here
    // would play a music bed over one static frame until proxy processing ends.
    if (this.#standIn || (this.#playing && (a === 'poster' || b === 'poster'))) {
      this.#picturePending = true
      this.#complete = false
    } else if (this.#playing && !this.#waiting) this.#audio?.schedule(t)
    const s = this.stats
    s.framesComposited++
    if (this.#playing && !this.#waiting && !this.#complete) s.inexactFrames++
    s.frameExact = this.#complete
    s.textureUploads = comp.stats.uploads
    s.drawCalls = comp.stats.draws
    s.renderWidth = w
    s.renderHeight = h
    this.#warm(comp)
    if ((s.framesComposited & 31) === 0) comp.sweep()
  }

  /**
   * The main clip's subject, cut out over the "behind subject" text. A clip without a matte
   * has nothing to draw, so the text simply stays on top of it, as in the export. Subjects
   * cross-fade during any transition.
   */
  #drawSubject(t: number, a: Slot, b: Slot | undefined, progress: number): void {
    const ctx = this.#subject
    if (!ctx || !this.#behindText) return
    const comp = this.#comp!
    const visible = this.#behindClips.some((c) => t >= c.start && t < c.start + c.duration)
    if (!visible) {
      if (this.#subjectShown) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      this.#subjectShown = false
      return
    }
    comp.clear('a', 0, 0, 0, 0)
    this.#layer('a', a, t, b ? 1 - progress : 1)
    if (b) this.#layer('a', b, t, progress)
    const bar = letterboxBar(this.#project?.settings.letterbox)
    if (bar > 0) comp.bars('a', bar / 1920)
    const img = comp.readCutout('a', this.#subjectPixels)
    this.#subjectPixels = img
    const c = ctx.canvas
    if (c.width !== img.width || c.height !== img.height) {
      c.width = img.width
      c.height = img.height
    }
    const box = this.#behindText.canvas.style.cssText
    if (c.style.cssText !== box) c.style.cssText = box
    ctx.putImageData(img, 0, 0)
    this.#subjectShown = true
  }

  /** Poster of a clip whose own picture is still loading, for a reel just opened. */
  #standInOf(clip: VisualClip): ImageSource | undefined {
    if (clip.type === 'sticker') return undefined
    const a = this.#assets[clip.assetId]
    if (!this.#opts.posterUrl || a?.thumbnails !== 'ready' || a.paper) return undefined
    if (a.kind !== 'image' && (a.kind !== 'video' || !a.hasVideo)) return undefined
    let s = this.#posters.get(a.id)
    if (!s) {
      s = new ImageSource(this.#opts.posterUrl(a.id), this.#images)
      this.#posters.set(a.id, s)
    }
    return s
  }

  /** Whether a main clip can be drawn: from its own pixels, or its poster is here. */
  #canStandIn(status: PictureStatus, slot: Slot): boolean {
    const own = status !== 'loading' && status !== 'unavailable'
    return own || (!!slot.clip && !!this.#standInOf(slot.clip)?.info)
  }

  /** What to draw a clip from. */
  #sourceOf(clip: VisualClip, srcT: number): PixelSource | undefined {
    const src = this.#pool.get(clip)
    if (!this.#standIn || clip.type === 'sticker' || (src && isFrameAt(src, srcT))) return src
    const poster = this.#standInOf(clip)
    return poster?.info ? poster : src
  }

  #pictureStatus(slot: Slot): PictureStatus {
    const clip = slot.clip
    if (!clip || clip.type === 'sticker') return
    const asset = this.#assets[clip.assetId]
    if (clip.type === 'video' && asset?.kind !== 'image') {
      const src = this.#pool.get(clip)
      if (src && isFrameAt(src, sourceTimeAt(clip, slot.local)))
        return src.kind === 'image' ? 'poster' : undefined
      if (asset && !proxyPending(asset) && this.#pool.failed(clip)) return 'unavailable'
      return 'loading'
    }
    if (this.#pool.get(clip)?.info) return
    if (asset && this.#pool.failed(clip)) return 'unavailable'
    return 'loading'
  }

  /** Background, below-main overlays and one main clip into `target`. */
  #mainFrame(
    target: TargetName,
    main: Slot,
    overlays: readonly Slot[],
    below: number,
    bg: readonly [number, number, number],
    fill: boolean,
    t: number,
  ): void {
    const comp = this.#comp!
    comp.clear(target, bg[0], bg[1], bg[2])
    const clip = main.clip
    if (fill && clip && clip.type !== 'sticker') {
      const srcT = sourceTimeAt(clip, main.local)
      const src = this.#sourceOf(clip, srcT)
      const info = src && asLayerSource(src, this.#assets[clip.assetId])
      const frame = src && info ? src.frame(srcT) : null
      if (info && frame) {
        const d = this.#fill
        d.key = poolKey(clip)
        d.image = frame.image
        d.version = frame.version
        computeLayer(clip, main.local, info, this.#layerCtx, d.layer) // for the crop rect
        computeFill(info, d.layer.uv, d.layer)
        d.adjOn = false
        d.blurPx = BACKGROUND_BLUR_PX
        d.lut = undefined
        d.keyOn = false
        d.blend = 0
        d.bgMode = BG_MODE.off
        d.border[3] = 0
        comp.layer(target, d)
      }
    }
    for (let i = 0; i < below; i++) this.#layer(target, overlays[i]!, t)
    if (clip) this.#layer(target, main, t)
  }

  /**
   * Draw one clip slot as a layer. With `subject` (0..1 strength) only its cut-out subject is
   * drawn, without effects, like the export's subject pass; nothing when it has no matte.
   */
  #layer(target: TargetName, slot: Slot, t: number, subject?: number): void {
    const clip = slot.clip
    if (!clip) return
    const isMedia = clip.type !== 'sticker'
    const srcT = isMedia ? sourceTimeAt(clip, slot.local) : 0
    const src = this.#sourceOf(clip, srcT)
    if (!src) {
      // a clip still waiting for its proxy (and poster) is skipped, not waited for
      if (
        !this.#waitingForProxy(clip) &&
        !this.#pool.failed(clip) &&
        !(clip.type === 'video' && this.#pool.size >= this.#pool.cap)
      )
        this.#complete = false
      return
    }
    if (isMedia && clip.backdrop && subject === undefined)
      this.#comp!.clear(target, ...hexToRgb(clip.backdrop))
    const info = asLayerSource(src, isMedia ? this.#assets[clip.assetId] : undefined)
    const frame = info ? src.frame(srcT) : null
    if (!info || !frame) {
      if (!src.error) this.#complete = false
      return
    }
    if (!frame.exact) this.#complete = false
    const d = this.#nextDraw()
    d.key = poolKey(clip)
    d.image = frame.image
    d.version = frame.version
    computeLayer(clip, slot.local, info, this.#layerCtx, d.layer)
    d.seed = (t / 1e6) % 97
    if (isMedia) {
      const m = clip
      const u = adjustUniforms(m.adjustments)
      d.adjOn = u.on
      d.adj.set(u.adj)
      d.curves = u.curves
      d.blurPx = u.blurPx
      const f = m.filter
      d.lut = f && f.intensity > 0 ? this.#luts?.get(f.ref) : undefined
      // a LUT still loading makes the frame provisional; a missing/broken one is skipped
      if (f && f.intensity > 0 && !d.lut && this.#luts?.pending(f.ref)) this.#complete = false
      d.lutMix = f?.intensity ?? 0
      d.keyOn = !!m.chromaKey?.enabled
      if (m.chromaKey?.enabled) d.keyParams.set(chromaKeyUniforms(m.chromaKey))
      d.blend = BLEND_ID[m.blendMode]
      this.#background(d, m, srcT)
      d.border[3] = 0
      if (m.border && m.border.width > 0 && d.bgMode !== BG_MODE.remove) {
        d.border.set(hexToRgb(m.border.color))
        d.border[3] = m.border.width * d.layer.scale
      }
    } else {
      d.border[3] = 0
      d.adjOn = false
      d.blurPx = 0
      d.lut = undefined
      d.keyOn = false
      d.blend = 0
      d.bgMode = BG_MODE.off
    }
    if (subject !== undefined) {
      if (!isMedia || !this.#matteFrame(d, clip, srcT)) return
      d.bgMode = BG_MODE.remove
      d.border[3] = 0
      d.blend = 0
      d.layer.opacity *= subject
      resetEffectState(d.layer.fx)
    }
    this.#comp!.layer(target, d)
  }

  /**
   * AI background of a media layer: the matte frame at the same source time plus the
   * background parameters (core's BACKGROUND_BLUR_SIGMA / MATTE_FEATHER_SIGMA, as exported).
   * Without a matte frame yet the layer draws unmodified and the frame is provisional.
   */
  #background(d: LayerDraw, clip: MediaClip, srcT: number): void {
    d.bgMode = BG_MODE.off
    const bg = clip.background
    if (!bg || bg.mode === 'keep' || !this.#matteFrame(d, clip, srcT)) return
    d.bgBlurPx = bg.blur * BACKGROUND_BLUR_SIGMA
    const rgb = hexToRgb(bg.color)
    d.bgColor[0] = rgb[0]
    d.bgColor[1] = rgb[1]
    d.bgColor[2] = rgb[2]
    d.bgMode = BG_MODE[bg.mode]
    if (bg.mode !== 'image') return
    const img = this.#bgImage(bg.assetId)
    const f = img?.info ? img.frame() : null
    if (!img?.info || !f) {
      if (img && !img.error) this.#complete = false
      d.bgMode = BG_MODE.color
      return
    }
    d.bgImage.key = `bg|${bg.assetId ?? ''}`
    d.bgImage.image = f.image
    d.bgImage.version = f.version
    coverRect(
      d.layer.width / Math.max(1e-6, d.layer.height),
      img.info.width / Math.max(1, img.info.height),
      d.bgUV,
    )
  }

  /** Set the layer's matte to the frame at `srcT`; false when there is none (yet). */
  #matteFrame(d: LayerDraw, clip: MediaClip, srcT: number): boolean {
    if (!this.#matteUrl(clip)) return false
    const src = this.#mattes.get(clip)
    const frame = src?.info ? src.frame(srcT) : null
    if (!frame) {
      if (!src?.error) this.#complete = false
      return false
    }
    if (!frame.exact) this.#complete = false
    d.matte.key = `m|${poolKey(clip)}`
    d.matte.image = frame.image
    d.matte.version = frame.version
    d.featherPx = (clip.background?.feather ?? 0) * MATTE_FEATHER_SIGMA
    return true
  }

  /** The topmost overlay of a frame that hides all below it, or -1. */
  #coverOf(plan: FramePlan): number {
    if (!this.#cover?.any) return -1
    for (let i = plan.overlayCount - 1; i >= plan.overlaysBelowMain; i--) {
      const { clip } = plan.overlays[i]!
      if (!this.#cover.covers(clip) || this.#pool.failed(clip!)) continue
      // Whoever stands in front of the text is cut out of the main picture.
      return this.#underBehindText(plan.mainA.clip) || this.#underBehindText(plan.mainB.clip)
        ? -1
        : i
    }
    return -1
  }

  /** Whether a clip can be seen now or before `end`. */
  #seenSoon(s: Slot, t: number, end: number, cover: number): boolean {
    const clip = s.clip!
    if (s.start <= t && s.trackIndex >= cover) return true
    if (this.#underBehindText(clip)) return true
    return this.#cover!.seenFrom(s.trackIndex, Math.max(t, s.start), s.start + clip.duration) <= end
  }

  /**
   * Hands the graphics chip the next picture that is to come, one a frame. At its cut it would
   * have to take all of them at once, and the picture stands still for as long as that lasts.
   */
  #warm(comp: Compositor): void {
    if (comp.stats.uploads > 0) return
    for (const clip of this.#needed) {
      const src = this.#pool.get(clip)
      if (src?.kind !== 'image') continue
      const frame = src.frame(0)
      if (frame && comp.prepare(frame.image)) return
    }
  }

  /** Keep decoders for visible + upcoming clips open and tell them what is wanted. */
  #updatePool(t: number, index: TimelineIndex, cover: number): void {
    const horizon = this.#playing ? PLAY_HORIZON_US : PAUSE_HORIZON_US
    const slots = this.#collect
    let n = index.collect(t, horizon, slots)
    if (this.#cover?.any) {
      // What lies under something else until then is neither loaded nor kept.
      const top = cover < 0 ? -1 : this.#plan.overlays[cover]!.trackIndex
      let k = 0
      for (let i = 0; i < n; i++) {
        const s = slots[i]!
        if (!this.#seenSoon(s, t, t + horizon, top)) continue
        slots[i] = slots[k]!
        slots[k++] = s
      }
      n = k
    }
    // visible-first priority = ascending rendered start (insertion sort: n is tiny)
    for (let i = 1; i < n; i++) {
      const s = slots[i]!
      let j = i - 1
      while (j >= 0 && slots[j]!.start > s.start) {
        slots[j + 1] = slots[j]!
        j--
      }
      slots[j + 1] = s
    }
    const clips = this.#needed
    clips.length = n
    for (let i = 0; i < n; i++) clips[i] = slots[i]!.clip!
    // Reserve decoder slots for both sides of a main transition before overlays.
    for (let side = 1; side >= 0; side--) {
      const main = side ? this.#plan.mainB.clip : this.#plan.mainA.clip
      if (!main) continue
      const i = clips.indexOf(main)
      if (i > 0) {
        clips.copyWithin(1, 0, i)
        clips[0] = main
      }
    }
    const now = performance.now()
    this.#pool.update(clips, n, now)
    // Only clips with a cut-out to show: offered without one, a clip would count as failed and
    // turning its background on later would change nothing until the reel is reopened.
    const matted = this.#matted
    let m = 0
    for (let i = 0; i < n; i++) if (this.#matteUrl(clips[i]!)) matted[m++] = clips[i]!
    matted.length = m
    this.#mattes.update(matted, m, now)
    this.#retryLater()
    const playing = this.#playing && !this.#waiting
    for (let i = 0; i < n; i++) {
      const s = slots[i]!
      const clip = s.clip!
      if (clip.type === 'sticker') continue
      const local = s.local >= 0 ? s.local : 0
      const t = sourceTimeAt(clip, local)
      const rate = sourceRateAt(clip, local)
      const play = s.local >= 0 && playing // pre-roll: first frame only
      this.#pool.get(clip)?.want(t, play, rate)
      this.#mattes.get(clip)?.want(t, play, rate)
    }
  }

  /* ------------------------------------------------------------------ snapshot / teardown */

  async snapshot(
    opts: { type?: 'image/png' | 'image/webp'; quality?: number } = {},
  ): Promise<Blob> {
    if (this.#lost || !this.#comp) throw new GlError('WebGL context lost')
    this.#render(this.#time)
    if (this.#picturePending)
      throw new GlError(
        this.#pictureUnavailable
          ? 'Photo preview unavailable'
          : 'The current picture is still loading',
      )
    const img = this.#comp.readPixels()
    const out = new OffscreenCanvas(img.width, img.height)
    const ctx = out.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    ctx.putImageData(img, 0, 0)
    const drawText = async (layer: TextLayer | undefined) => {
      const text = await layer?.capture(this.#time)
      if (!text || text.width <= 0 || text.height <= 0) return
      const bmp = await createImageBitmap(
        new ImageData(new Uint8ClampedArray(text.data), text.width, text.height),
      )
      ctx.drawImage(bmp, 0, 0, img.width, img.height)
      bmp.close()
    }
    await drawText(this.#behindText)
    if (this.#subject && this.#subjectShown)
      ctx.drawImage(this.#subject.canvas, 0, 0, img.width, img.height)
    await drawText(this.#text)
    return out.convertToBlob({ type: opts.type ?? 'image/png', quality: opts.quality ?? 0.92 })
  }

  destroy(): void {
    if (this.#destroyed) return
    this.#destroyed = true
    if (this.#touch) {
      const doc = this.#canvas.ownerDocument
      doc.removeEventListener('visibilitychange', this.#visibility)
      doc.defaultView?.removeEventListener('pagehide', this.#hide)
      doc.defaultView?.removeEventListener('pageshow', this.#visibility)
    }
    cancelAnimationFrame(this.#raf)
    clearTimeout(this.#assTimer)
    clearTimeout(this.#recheckTimer)
    clearTimeout(this.#retryTimer)
    this.#canvas.removeEventListener('webglcontextlost', this.#onLost)
    this.#canvas.removeEventListener('webglcontextrestored', this.#onRestored)
    this.#pool.closeAll()
    this.#mattes.closeAll()
    for (const s of this.#bgImages.values()) s.close()
    this.#bgImages.clear()
    this.#images.clear()
    this.#audio?.destroy()
    this.#text?.destroy()
    this.#behindText?.destroy()
    this.#subject?.canvas.remove()
    this.#luts?.clear()
    this.#comp?.dispose()
    this.#listeners.clear()
    const g = globalThis as { __rfPreviewStats?: PreviewStats }
    if (g.__rfPreviewStats === this.stats) delete g.__rfPreviewStats
  }
}

/**
 * Cover-fit rect (u0, v0, u1, v1 in image UV) of an image with aspect `ia` filling a frame
 * with aspect `fa` — the export's `scale=…:force_original_aspect_ratio=increase,crop`.
 */
export function coverRect(fa: number, ia: number, out: Float32Array): void {
  if (ia > fa) {
    const w = fa / ia
    out[0] = (1 - w) / 2
    out[1] = 0
    out[2] = (1 + w) / 2
    out[3] = 1
  } else {
    const h = ia / fa
    out[0] = 0
    out[1] = (1 - h) / 2
    out[2] = 1
    out[3] = (1 + h) / 2
  }
}

/** Create a preview engine drawing into `canvas` (which it owns until `destroy()`). */
export function createPreviewEngine(
  canvas: HTMLCanvasElement,
  opts: PreviewEngineOptions,
): PreviewEngine {
  return new Engine(canvas, opts)
}
