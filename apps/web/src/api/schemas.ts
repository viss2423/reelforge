/**
 * Response schemas for endpoints whose payloads are not core model types. Core types
 * (Project, Asset, Job, PackIndex, PackManifest) are validated with the core zod schemas.
 * Objects are `looseObject` so additive server changes never break older clients.
 *
 * Only types and DEV-guarded validation may reference this module: production code paths
 * must not import values from it, so the whole module (and zod) stays out of the bundle.
 */
import { Asset, PackIndex, PackManifest, Project, ReelStatus } from '@reelforge/core'
import { z } from 'zod'

const Build = z.looseObject({ sha: z.string(), date: z.string() })
export const Health = z.looseObject({
  ok: z.boolean(),
  version: z.string(),
  /** Commit the server runs. */
  build: Build.optional(),
  /** Build of the web app the server serves. */
  web: Build.optional(),
  /** Port of the plain-HTTP pairing page (certificate download). */
  httpPort: z.number().optional(),
})
export type Health = z.infer<typeof Health>

export const PairResult = z.looseObject({ token: z.string().min(1), deviceId: z.string().min(1) })
export type PairResult = z.infer<typeof PairResult>

export const Device = z.looseObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.string().optional(),
  lastSeenAt: z.string().optional(),
  /** The browser it paired from (names generic devices in Settings). */
  userAgent: z.string().optional(),
  /** True for the device making the request. */
  current: z.boolean().optional(),
  /** An event socket is open right now. */
  online: z.boolean().optional(),
  /** Web build the device last ran. */
  clientBuild: z.string().optional(),
  /** How it last reached the host (see host.ts DeviceConnection). */
  connection: z
    .looseObject({
      kind: z.enum(['this-computer', 'lan', 'tailscale', 'internet', 'unknown']),
      address: z.string(),
      proxied: z.literal(true).optional(),
      tailscale: z
        .looseObject({
          state: z.enum(['direct', 'relayed', 'idle']),
          via: z.string().optional(),
          peer: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
})
export type Device = z.infer<typeof Device>

export const ProjectSummary = z.looseObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  revision: z.number().optional(),
  thumbAssetId: z.string().optional(),
  duration: z.number(),
  /** When the rendered cover was last written (ms); absent without a cover. */
  coverAt: z.number().optional(),
  /** While the host makes it, and since. */
  reel: ReelStatus.optional(),
})
export type ProjectSummary = z.infer<typeof ProjectSummary>

const Encoders = z.looseObject({
  h264: z.string().optional(),
  hevc: z.string().optional(),
  av1: z.string().optional(),
})

/** `host` of `GET /api/system`: per area, what the server chose on this machine and why. */
const HostProfile = z.looseObject({
  ram: z.looseObject({ total: z.number(), nominalGb: z.number() }).optional(),
  choices: z.array(
    z.looseObject({
      area: z.string(),
      choice: z.string(),
      why: z.string(),
      warn: z.boolean().optional(),
    }),
  ),
  setupAt: z.string().nullish(),
})

/** `GET /api/system`. Every field optional except version: the UI shows "—" for gaps. */
export const SystemInfo = z.looseObject({
  version: z.string(),
  hostname: z.string().optional(),
  platform: z.string().optional(),
  cpu: z.looseObject({ model: z.string(), threads: z.number() }).optional(),
  memory: z.looseObject({ total: z.number(), free: z.number() }).optional(),
  gpu: z.string().optional(),
  ffmpegVersion: z.string().optional(),
  hwEncoders: Encoders.optional(),
  /** CPU encoders compiled into the host's FFmpeg; a codec missing here (and in hwEncoders) can't be exported. */
  swEncoders: Encoders.optional(),
  whisper: z.looseObject({ installed: z.boolean(), models: z.array(z.string()) }).optional(),
  /** Local language model (AI hooks, best moments, captions emphasis). */
  llm: z
    .looseObject({
      installed: z.boolean(),
      model: z.string().nullish(),
      speculative: z.boolean().optional(),
    })
    .optional(),
  /** Parakeet speech recognition (CPU) is installed. */
  parakeet: z.boolean().optional(),
  /** Optional models: TransNetV2 shot detection, DeepFilterNet3 Clean voice. */
  aiModels: z.looseObject({ shots: z.boolean(), cleanVoice: z.boolean() }).optional(),
  disk: z.looseObject({ free: z.number(), total: z.number() }).optional(),
  urls: z.array(z.string()).optional(),
  tailscale: z
    .looseObject({ ip: z.string().optional(), hostname: z.string().optional() })
    .optional(),
  /** What runs where on the host, and why (Diagnostics → Host profile). */
  host: HostProfile.optional(),
})
export type SystemInfo = z.infer<typeof SystemInfo>

/** `GET /api/system` as the server sends it: tool details are nested under `toolchain`. */
export const SystemWire = z.looseObject({
  version: z.string(),
  hostname: z.string().optional(),
  platform: z.string().optional(),
  cpu: z.looseObject({ model: z.string(), threads: z.number() }).optional(),
  memory: z.looseObject({ total: z.number(), free: z.number() }).optional(),
  disk: z.looseObject({ free: z.number(), total: z.number() }).nullish(),
  gpu: z.string().nullish(),
  host: HostProfile.nullish(),
  toolchain: z
    .looseObject({
      ffmpegVersion: z.string().optional(),
      hwEncoders: Encoders.optional(),
      swEncoders: Encoders.nullish(),
      whisper: z.string().nullish(),
      whisperModels: z.array(z.string()).optional(),
      llm: z
        .looseObject({
          installed: z.boolean(),
          model: z.string().nullish(),
          speculative: z.boolean().optional(),
        })
        .optional(),
      asr: z.looseObject({ parakeet: z.boolean() }).optional(),
      models: z.looseObject({ shots: z.boolean(), cleanVoice: z.boolean() }).optional(),
    })
    .optional(),
  urls: z.array(z.string()).optional(),
  tailscale: z
    .looseObject({
      running: z.boolean().optional(),
      dnsName: z.string().optional(),
      ips: z.array(z.string()).optional(),
    })
    .nullish(),
})
export type SystemWire = z.infer<typeof SystemWire>

export const UploadInit = z.looseObject({
  uploadId: z.string().min(1),
  chunkSize: z.number().int().positive(),
})
export type UploadInit = z.infer<typeof UploadInit>

/** `POST /api/uploads` when the file's fingerprint is already in the library. */
export const UploadDuplicate = z.looseObject({ duplicate: z.literal(true), asset: Asset })
export type UploadDuplicate = z.infer<typeof UploadDuplicate>

/** `GET /api/assets/usage`: asset id → the projects that use it. */
export type AssetUsage = Record<string, Array<{ id: string; name: string }>>

export const UploadStatus = z.looseObject({ received: z.array(z.number().int().nonnegative()) })
export type UploadStatus = z.infer<typeof UploadStatus>

export const SaveResult = z.looseObject({ revision: z.number().int().nonnegative() })
export type SaveResult = z.infer<typeof SaveResult>

export const ConflictBody = z.looseObject({ project: Project })

/** `GET /api/packs` as sent. Manifests may arrive as an array or keyed by pack id. */
export const PacksWire = z.looseObject({
  index: PackIndex,
  manifests: z.union([z.array(PackManifest), z.record(z.string(), PackManifest)]),
})
export type PacksWire = z.infer<typeof PacksWire>

/** Normalised packs payload used by the app. */
export interface Packs {
  index: PackIndex
  manifests: PackManifest[]
}

/* ------------------------------------------------------------------ trends */

/** Where a trend is in its life on the charts. */
export const TrendLifecycle = z.enum(['new', 'rising', 'peaking', 'steady', 'fading'])
export type TrendLifecycle = z.infer<typeof TrendLifecycle>

const TrendSignalWire = z.looseObject({
  text: z.string(),
  weight: z.number(),
  sources: z.array(z.string()),
  lifecycle: TrendLifecycle.optional(),
  /** -1..1, positive = climbing. */
  velocity: z.number().optional(),
  /** Places gained in ~24 h. */
  rankDelta: z.number().optional(),
  /** Source-reported growth per day (0.12 = +12 %). */
  growth: z.number().optional(),
  niches: z.array(z.string()).optional(),
  /** In one of the owner's niches (Settings → Trends) or a niche they liked (thumbs-up). */
  forYou: z.boolean().optional(),
  /** Social platforms whose sources report it ("Trending on TikTok"). */
  platforms: z.array(z.string()).optional(),
  /** The owner's vote on it (thumbs-down topics are hidden by the host). */
  vote: z.enum(['up', 'down']).optional(),
})

/** `PUT /api/trends/settings` (partial) and its echo. */
export const TrendSettings = z.looseObject({
  autoPublish: z.boolean(),
  niches: z.array(z.string()).optional(),
  disabledSources: z.array(z.string()).optional(),
  enabledOptIn: z.array(z.string()).optional(),
})
export type TrendSettings = z.infer<typeof TrendSettings>
export type TrendSignalWire = z.infer<typeof TrendSignalWire>

export const ReelIdea = z.looseObject({
  topic: z.string(),
  title: z.string(),
  hooks: z.array(z.string()),
  shots: z.array(z.string()),
  caption: z.string(),
  hashtags: z.array(z.string()),
  /** `<packId>/<templateId>` or '' */
  template: z.string(),
})
export type ReelIdea = z.infer<typeof ReelIdea>

export const TrendVote = z.enum(['up', 'down'])
export type TrendVote = z.infer<typeof TrendVote>

/** `POST /api/trends/feedback` answer and `GET /api/trends` `feedback`: votes + niche affinity. */
export const TrendFeedback = z.looseObject({
  /** Newest last; topics are the host's normalised topic text. */
  votes: z.array(z.looseObject({ topic: z.string(), vote: TrendVote, at: z.string() })),
  /** Niche → -1..1 learnt from the votes (decays over weeks). */
  affinity: z.record(z.string(), z.number()),
})
export type TrendFeedback = z.infer<typeof TrendFeedback>

/** `GET /api/trends`: the trend engine's latest results (Trending Now, Settings → Trends). */
export const Trends = z.looseObject({
  enabled: z.boolean(),
  generatedAt: z.string().nullable(),
  /** Last cheap re-rank on fresh source data (every 10 minutes when something arrived). */
  rerankedAt: z.string().nullable().optional(),
  lastError: z.string().nullable(),
  stale: z.boolean(),
  running: z.boolean(),
  nextRunAt: z.string().nullable(),
  sources: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      state: z.enum(['ok', 'error', 'disabled']),
      items: z.number(),
      error: z.string().optional(),
      /** Switched off in Settings → Trends. */
      off: z.boolean().optional(),
      /** Off unless switched on (Instagram trending audio). */
      optIn: z.boolean().optional(),
      regions: z.array(z.string()).optional(),
      credit: z.looseObject({ label: z.string(), url: z.string() }).optional(),
      /** Last successful fetch (ISO). */
      checkedAt: z.string().optional(),
      /** Next time it is due (ISO). */
      nextAt: z.string().optional(),
      /** Social platform it speaks for (tiktok, instagram, x, youtube). */
      platform: z.string().optional(),
      /** Why an opt-in source starts off (terms). */
      terms: z.string().optional(),
    }),
  ),
  /** Scope shown: 'ALL' (all regions blended) or a region code. */
  region: z.string().optional(),
  regions: z.array(z.looseObject({ code: z.string(), weight: z.number() })).optional(),
  niche: z.string().nullable().optional(),
  niches: z.array(z.string()).optional(),
  /** Items that just turned Rising (topics, sounds, formats). */
  rising: z.array(TrendSignalWire.extend({ kind: z.string() })).optional(),
  /** Attribution the sources' terms ask for (kworb, GetSongBPM backlink…). */
  credits: z.array(z.looseObject({ label: z.string(), url: z.string() })).optional(),
  /** Formats going round as data to cut with (`readRecipes` checks each). */
  recipes: z.array(z.unknown()).optional(),
  topics: z.array(TrendSignalWire),
  hashtags: z.array(z.string()),
  formats: z.array(TrendSignalWire),
  aesthetics: z.array(TrendSignalWire),
  sounds: z.array(
    z.looseObject({
      title: z.string(),
      artist: z.string().optional(),
      bpm: z.number(),
      measured: z.boolean(),
      sources: z.array(z.string()),
      platforms: z.array(z.string()).optional(),
      link: z.string(),
      genre: z.string().optional(),
      mood: z.string().optional(),
      energy: z.number().optional(),
      firstSeen: z.string().optional(),
      fresh: z.boolean().optional(),
      lifecycle: TrendLifecycle.optional(),
      velocity: z.number().optional(),
      growth: z.number().optional(),
      climb: z.number().optional(),
      key: z.string().optional(),
    }),
  ),
  items: z.array(
    z.looseObject({
      ref: z.string(),
      collection: z.string(),
      name: z.string(),
      trend: z.string(),
      createdAt: z.string(),
      fresh: z.boolean(),
    }),
  ),
  ideas: z.array(ReelIdea),
  /** Thumbs up/down on topics and ideas (older hosts do not send it). */
  feedback: TrendFeedback.optional(),
  llm: z.looseObject({ used: z.boolean() }),
  settings: TrendSettings,
  publishAvailable: z.boolean(),
  /** Synced trending-sound previews are enabled on the host (TRENDS_SOUND_PREVIEW=1). */
  soundPreview: z.boolean().optional(),
  publish: z
    .looseObject({ at: z.string(), status: z.string(), url: z.string().optional() })
    .nullable(),
})
export type Trends = z.infer<typeof Trends>

/** `GET /api/trends/sounds/preview-info` */
export const SoundPreviewInfo = z.looseObject({
  available: z.boolean(),
  source: z.string().optional(),
  duration: z.number().optional(),
  link: z.string().optional(),
})
export type SoundPreviewInfo = z.infer<typeof SoundPreviewInfo>

/** `POST /api/trends/sounds/beats` */
export const SoundBeats = z.looseObject({
  bpm: z.number(),
  beats: z.array(z.number()),
  downbeats: z.array(z.number()),
  duration: z.number(),
  engine: z.string(),
})
export type SoundBeats = z.infer<typeof SoundBeats>

/**
 * One entry of the host's learning log (`/api/assist/log`): a chat or Ask-to-edit request
 * the assistant could not do. Request text, intent names, outcome and reader only.
 */
export const AssistLogInput = z.object({
  surface: z.enum(['chat', 'ask']),
  request: z.string(),
  intents: z.array(z.string()),
  outcome: z.enum(['not_understood', 'undone']),
  ranker: z.enum(['llm', 'keywords']),
})
/** What the editor sends; the host stamps `at`. */
export type AssistLogInput = z.infer<typeof AssistLogInput>
export const AssistLogEntry = z.looseObject({ ...AssistLogInput.shape, at: z.string() })
export type AssistLogEntry = z.infer<typeof AssistLogEntry>
