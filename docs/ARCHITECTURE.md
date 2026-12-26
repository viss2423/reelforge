# ReelForge Architecture

ReelForge is a self-hosted editor for vertical short-form video (Instagram Reels, TikTok,
YouTube Shorts — always 9:16). One machine (the **host**, e.g. a laptop that is always on)
runs the server and does all heavy work: decoding, AI, rendering, encoding. Any device
(the host itself, phones, tablets, other laptops) opens the installable web app (PWA) and
edits; edits sync live between devices.

```
 Phone / tablet / laptop (PWA)                       Host machine
┌──────────────────────────────┐   HTTPS + WS   ┌──────────────────────────────────────┐
│ React 19 editor UI           │ ─────────────► │ Fastify 5 API  (apps/server)         │
│ Preview engine (WebGL2 +     │ ◄───────────── │  ├─ SQLite store (projects/assets)   │
│  JASSUB/libass for text)     │  proxies, thumbs│  ├─ Job queue (resource classes)    │
│ plays 540p proxies only      │  waveforms, ASS │  ├─ Media: probe/proxy/thumbs/wave  │
│ Immer patches + undo/redo    │                 │  ├─ Render: core compiler → FFmpeg  │
└──────────────────────────────┘                 │  │   (AMF/NVENC/QSV GPU encode)      │
                                                 │  ├─ AI: whisper.cpp, silence, beats, │
                                                 │  │   scenes, reframe (ONNX)          │
                                                 │  └─ Packs: auto-sync from GitHub     │
                                                 └──────────────────────────────────────┘
```

## Principles

1. **Host does the work.** Clients never decode originals or encode. The client only plays
   low-resolution proxies the host generated and composites them for preview.
2. **One model, two renderers, same result.** `@reelforge/core` owns the project model and
   compiles it to (a) an FFmpeg filter graph for export and (b) data the web preview draws.
   Text and captions are rendered by **libass in both places** (FFmpeg `ass` filter on the
   host, JASSUB WASM in the browser) from the same generated `.ass`, so what you see is what
   you export.
3. **Performance first.** GPU encode by default with verified fallback, proxies with short
   GOP for instant scrubbing, filter graphs instead of intermediate files, worker threads
   for CPU analysis, no blocking I/O on the request path, virtualised timeline rendering.
4. **Pure core, thin edges.** Every timeline operation is a pure function in `core` with
   unit + property tests. Server and web are adapters.
5. **Reels only.** Canvas is fixed at 1080×1920; export resolution scales that.

## Repository layout and ownership

| Path            | Package             | Responsibility                                                                                                                                                      |
| --------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core` | `@reelforge/core`   | schema (zod), time utils, animation/easing evaluation, timeline ops, ASS generation, FFmpeg render compiler, pack schema                                            |
| `apps/server`   | `@reelforge/server` | Fastify API, auth/pairing, HTTPS/local CA, SQLite, uploads, media derivation, job queue, WebSocket events, export runner, AI jobs, pack sync, serving the web build |
| `apps/web`      | `@reelforge/web`    | React PWA: projects, media library/upload, editor (timeline, tools, inspector), preview engine, export UI, pairing                                                  |
| `packs/`        | —                   | Trend packs (JSON + LUTs + stickers) and OFL fonts, auto-pulled by every install                                                                                    |
| `scripts/`      | —                   | `setup.mjs` (downloads whisper.cpp + models, checks FFmpeg), Windows autostart/firewall scripts, pack build tool                                                    |
| `docs/`         | —                   | This document                                                                                                                                                       |

## Conventions

- Node **26 LTS**, TypeScript **7** (`tsc` native), ESM everywhere, `.ts` import specifiers.
  The server runs TypeScript directly via Node's built-in type stripping (no build step), so
  server code must use **erasable syntax only** (no `enum`, no `namespace`, no parameter
  properties). Use zod enums / union types instead.
- Times are integer **microseconds** everywhere (`Us`). Spatial values in canvas px.
- Lint: `oxlint --type-aware`. Format: Prettier. Tests: Vitest (unit/integration), Playwright (e2e).
- No `any` without a comment explaining why. No `console.log` in committed code (use logger).
- Every module ships with tests. Integration tests that need FFmpeg generate their own
  fixtures with `lavfi` (`testsrc2`, `sine`, `anullsrc`) — no binary fixtures in git.
- Commits: conventional commits (`feat(core): …`). **No co-author / tool attribution trailers.**

## Core (`@reelforge/core`)

```
src/schema.ts        project/asset/job/event model (zod) — THE contract
src/packs.ts         trend pack schemas
src/time.ts          microsecond helpers
src/animation.ts     easing functions, evaluate(Animatable, t), pack animation evaluation
src/ops/*.ts         pure timeline operations (mutate a draft in place; Immer-compatible)
src/validate.ts      invariants check → Issue[]
src/ass.ts           buildAss(project, ctx) → .ass document (text clips + captions)
src/compile/*.ts     compileRender(project, ctx) → RenderPlan (FFmpeg inputs + filter graph)
src/ids.ts           id generation (crypto.randomUUID-based, short)
```

### Operations (all `(draft: Project, …) => void` unless noted; throw `OpError` on invalid input)

- `createProject({ name, fps?, id?, now? }) → Project` — creates `main` track + one `audio` + one `text` track.
- `projectDuration(p) → Us`
- `findClip(p, clipId) → { track, clip, index } | undefined`
- `addTrack(p, kind, opts?) → Track`, `removeTrack(p, trackId)`
- `insertMediaClip(p, { trackId, asset, at?, index? }) → MediaClip` — main track: insert at index & ripple; others: place at `at`, find free spot.
- `insertAudioClip`, `insertTextClip`, `insertStickerClip`
- `splitClip(p, clipId, t)` — t in timeline time; both halves keep source mapping, keyframes split correctly.
- `trimClip(p, clipId, { start?, end? })` — edges in timeline time; main track ripples.
- `moveClip(p, clipId, { trackId?, start?, index? })`
- `deleteClips(p, clipIds, { ripple })`, `duplicateClip(p, clipId) → Clip`
- `slipClip(p, clipId, delta, { asset })` / `slipLimits` — moves a clip's content (in-point) inside its fixed span; clamped to the source, returns the applied delta.
- `rollEdit(p, clipId, delta, { assets })` / `rollLimits` — moves the cut between a main clip and the one before it; total length and all other clips unchanged.
- `trimClip(..., { ripple: true })` — on free tracks, later clips on the track shift by the duration change.
- `copyClips(p, ids) → ClipboardData` (plain JSON) / `pasteClips(p, data, { at })` — cross-track copy/paste with fresh ids; `moveClips(p, moves)` — atomic group move.
- `setClipSpeed(p, clipId, speed)` — recomputes duration; keeps start.
- `removeSourceRanges(p, clipId, ranges: {start,end}[])` — used by silence/filler removal: ranges are in the asset's **source** time; splits and removes, ripples main track, remaps captions.
- `buildCaptions(p, transcripts: Record<assetId, Word[]>, style)` — maps source-time words through main-track (and overlay video) clips into timeline time, drops words in cut regions.
- `syncToBeats(p, beats: Us[], { every?: 1|2|4, unit?: 'beat'|'bar', downbeats?: Us[], trackId? })` — re-times main-track clip boundaries to beat markers; with `unit: 'bar'` (and `downbeats`) cuts land on bar starts, and `every` 2/4 beats are phase-aligned to the downbeats. `beatGrid(beats, opts)` returns the grid it snaps to.
- `insertMusicClip(p, { asset, sourceStart?, length?, duck?, beats?, downbeats? })` — the music bed: from the chorus, trimmed to the reel, fades, beat/bar markers, replaces old music; `musicCredits`, `withoutMusic` (export "No music").
- `assembleAutoEdit(p, plan, assets) → AutoEditStats` — Auto Edit in one dispatch: moments in story order, look, music via `insertMusicClip`, cuts on beats or — with a clear downbeat grid (`hasClearDownbeats`, `musicSyncOptions`) — on bars, captions, hook text. `applyCaptionEmphasis` styles LLM-picked keywords.
- `applyTemplate(template, assets, { packs }) → Project`
- `applyAutoZoom(p, moments, { intensity })` / `zoomMoments(p)` / `removeAutoZoom` — punch-in `transform.scale` keyframes on emphasised words (bars without speech); clips flagged `autoZoom` own their scale keys.
- `removeTimelineRanges(p, ranges)` — transcript cutting: playback-time ranges → source cuts on main video clips (ripple, captions and stored caption tracks re-anchor); `wordsCutRange`, `fillerCutRanges`, `pauseCutRanges`, `transcriptFillers`, `longPauses`.
- `setCover` / `withCover(p)` — `Project.cover` (`t`, title, style, position); `withCover` adds the title as a locked text clip for the preview and the host's cover render.
- `addCaptionTrack` / `showCaptionTrack` / `captionPhrases` / `translatedWords` — `Project.captionTracks` hold other caption languages; translations keep the phrase timing.
- `parseEditRequest` / `normalizeActions` / `describeAction` (`assist.ts`) — the "Ask to edit" operation set and its offline keyword parser.
- `applyReframe(p, clipId, path: {t: Us, x: number}[])` — keyframes `transform.x` to follow subject.
- `normalizeMainTrack(p)` — enforces contiguity; called by ops that touch main.
- Time mapping helpers: `timelineToSource(clip, t)`, `sourceToTimeline(clip, s)`.

### Render compiler

```ts
compileRender(project: Project, ctx: CompileContext): RenderPlan

interface CompileContext {
  assets: Record<string, Asset & { path: string }>   // originals on disk
  settings: ExportSettings
  output: string                                    // output file path
  assPath?: string                                  // where the server wrote buildAss() output
  fontsDir: string
  resolveLut(ref: string): string | undefined       // pack LUT ref → .cube path
  resolveSticker(ref: string): string | undefined
  encoder: { video: string; args: string[] }        // chosen by the server (GPU or CPU)
}

interface RenderPlan {
  args: string[]            // full ffmpeg argv (without the binary), uses -/filter_complex <file>
  filterGraph: string       // written by the server to a temp file referenced in args
  filterGraphPath: string   // placeholder path the args reference (server substitutes/writes)
  duration: Us              // for progress
  frames: number
}
```

Graph shape: base colour/blur-fill canvas → main track clips (trim/setpts/speed/reverse,
scale+crop to fit, transform with expressions for keyframes, tonal/colour adjustments as one
`lutyuv` (the same curves the preview shader samples), `lut3d` + mix for filters, effects) chained with `xfade` for
transitions → `overlay` per overlay-track clip with `enable='between(t,a,b)'` → stickers →
`ass` (text + captions) → `scale` to export resolution → format. Audio: per clip `atrim`/
`asetpts`/`atempo` (rubberband when preservePitch) /`volume`/`afade`, `arnndn` for denoise,
sidechain ducking, `amix`, `loudnorm` → AAC 320k.

Snapshot tests assert graphs; server integration tests render real files and ffprobe them.

**AI background.** `MediaClip.background` (`keep|remove|blur|color|image`, `feather`) and
`TextClip.behindSubject` are optional schema fields. With `ctx.resolveMatte(assetId)` returning the
asset's matte (`matte.mkv`), a clip's pre stage also decodes the matte with identical trim / speed /
crop / flip / scale and merges it (`alphamerge`, then `overlay` on a blurred copy, colour or cover-fitted
image; `remove` leaves alpha for the sprite path). Text behind subject: `buildAss(…, { layer })` splits the
text into `front` / `behind` documents (`ctx.assPath` / `ctx.assBehindPath`); the behind text is burned
into the composite and the main track is rendered again as a transparent, matte-cut "subject pass" laid
over it. Clips without a ready matte export untouched. The preview applies the same math in the layer
shader (`uBgMode`), checked against FFmpeg and the CPU twin (`preview/color/background.ts`).

## Server (`@reelforge/server`)

Contracts live in `apps/server/src/contracts.ts` (DataPaths, Toolchain, Store, JobContext,
JobDefinition). Directory ownership:

```
src/index.ts          boot: config → toolchain detect → store → queue → packs → http(s)
src/config.ts         env + defaults (ports 8080 http / 8443 https, data dir ~/.reelforge);
                      REELFORGE_-prefixed names win (REELFORGE_HTTP(S)_PORT, _WEB_DIST,
                      _PACKS_SYNC=off); REELFORGE_TEST_PAIR_CODE is a test-only reusable code
src/toolchain.ts      locate ffmpeg/ffprobe/whisper; test-encode to verify GPU encoders
src/db/               node:sqlite (DatabaseSync) Store impl + migrations (WAL mode)
src/http/             Fastify app factory, routes, auth hook, static web, Range streaming
src/auth/             device pairing (6-digit rotating code + QR), tokens (hashed), cookie
src/net/              local CA + leaf cert for LAN IPs/hostnames, mDNS name, Tailscale detect
src/jobs/             queue with resource classes, priorities, cancellation, persistence, events
src/media/            uploads (chunked/resumable), probe, proxy, thumbnails sprite, waveform peaks
src/render/           export runner (compileRender → ffmpeg, progress, GPU fallback), preview renders
src/ai/               transcribe (whisper.cpp), silence, fillers, beats, scenes, reframe, denoise
src/packs/            pack sync from GitHub (sha256 verify, atomic swap), serving pack files,
                      flatFontsDir() → <data>/fonts-flat/<key> (libass fontsdir for renders)
```

### HTTP API (all JSON unless noted; all `/api/*` except `health` and `pair*` require auth)

Auth is a device token sent as `Authorization: Bearer <token>` **or** the `rf_token`
HttpOnly cookie (so `<video src>` works). Loopback clients on the host may obtain a token
without a code.

| Method | Path                                                                             | Body → Response                                                                                          |
| ------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`                                                                    | → `{ ok, version, build?, web?, httpPort? }`                                                             |
| GET    | `/api/cert-check`                                                                | public, CORS → 204 (the HTTP pairing page's "is the certificate trusted yet" probe)                      |
| GET    | `/api/diagnostics`                                                               | → `{ device, connection: { kind, address, tailscale? }, url, urls, server }` (Connection check)          |
| POST   | `/api/diagnostics/upload` · GET `/api/diagnostics/download?bytes=`               | raw bytes ≤ 4 MiB, discarded → `{ bytes, ms }` · random bytes (timed throughput probes)                  |
| GET    | `/api/pair/info`                                                                 | loopback only → `{ code, expiresAt, urls[], qrSvg }`                                                     |
| POST   | `/api/pair`                                                                      | `{ code, deviceName }` → `{ token, deviceId }` + cookie (rate limited)                                   |
| POST   | `/api/pair/local`                                                                | loopback only → `{ token, deviceId }` + cookie                                                           |
| GET    | `/api/devices` / DELETE `/api/devices/:id`                                       | list (last seen, `online`, `clientBuild`, `connection`) / revoke paired devices                          |
| GET    | `/api/system`                                                                    | `{ version, cpu, memory, disk, toolchain: { ffmpegVersion, hwEncoders, whisper… }, urls, tailscale }`    |
| GET    | `/api/projects`                                                                  | → summaries                                                                                              |
| POST   | `/api/projects`                                                                  | `{ name, templateRef?, assetIds? }` → Project                                                            |
| GET    | `/api/projects/:id`                                                              | → Project                                                                                                |
| PUT    | `/api/projects/:id`                                                              | `{ project, expectedRevision, deviceId }` → `{ revision }` · 409 `{ project }`                           |
| DELETE | `/api/projects/:id`                                                              |                                                                                                          |
| POST   | `/api/projects/:id/duplicate`                                                    | → Project                                                                                                |
| POST   | `/api/uploads`                                                                   | `{ name, size, mime, fingerprint?, chunkSize? }` → `{ uploadId, chunkSize }` (chunk 1–8 MiB)             |
| PUT    | `/api/uploads/:id/chunks/:index`                                                 | raw bytes → `{ received }` (idempotent)                                                                  |
| GET    | `/api/uploads/:id`                                                               | → `{ received: number[] }` (resume)                                                                      |
| POST   | `/api/uploads/:id/complete`                                                      | → Asset (enqueues probe→proxy/thumbnails/waveform)                                                       |
| GET    | `/api/assets` · `/api/assets/:id` · DELETE `/api/assets/:id`                     |                                                                                                          |
| GET    | `/api/assets/:id/original` · `/proxy`                                            | video/audio bytes, HTTP Range                                                                            |
| GET    | `/api/assets/:id/sound/:index`                                                   | ten seconds of a sound (MP4), for the preview until its light version is there                           |
| GET    | `/api/assets/:id/thumbs.jpg` · `/thumbs.json` · `/poster.jpg` · `/waveform.json` |                                                                                                          |
| GET    | `/api/assets/:id/matte?v=`                                                       | AI subject mask proxy (H.264 video / PNG still), 404 until the `matte` job is done                       |
| POST   | `/api/jobs`                                                                      | `{ kind, payload, projectId?, assetId? }` → Job                                                          |
| GET    | `/api/jobs?active=1&projectId=` · `/api/jobs/:id`                                |                                                                                                          |
| POST   | `/api/jobs/:id/cancel`                                                           |                                                                                                          |
| GET    | `/api/exports/:jobId/file`                                                       | MP4, Range, `?download=1` sets Content-Disposition                                                       |
| GET    | `/api/projects/:id/cover.jpg?size=thumb&download=1`                              | rendered reel cover (job `cover`); `GET /api/projects` summaries carry `coverAt`                         |
| GET    | `/api/projects/:id/chat` · POST · PATCH `/chat/:messageId` · DELETE              | reel chat history (messages, change lists, undo patches); deleted with the project                       |
| GET    | `/api/assist/log?limit=` · POST · DELETE                                         | learning log: chat / Ask requests not understood or undone right away (`<data>/assist/requests.jsonl`)   |
| POST   | `/api/projects/:id/make`                                                         | `{ options, clips }` → ReelStatus: the host makes the reel (job `autoedit`) once the clips are there     |
| GET    | `/api/projects/:id/make` · `/make/outcome`                                       | state, step, time left · the finished edit and the reel before it (Undo, Try another)                    |
| POST   | `/api/projects/:id/make/clips` · `/go` · `/cancel` · `/again`                    | more places for files · go on without the missing ones · stop · try again                                |
| GET    | `/api/push` · POST · DELETE · POST `/test`                                       | Web Push for this device: `{ key, on }` · subscription (browser push services only) · off · send one     |
| POST   | `/api/projects/:id/remake`                                                       | "make another reel from these": new project from the same photos/videos (no upload)                      |
| DELETE | `/api/projects/:id?media=unused`                                                 | also deletes media no other project uses (default keeps all media)                                       |
| GET    | `/api/assets/usage`                                                              | asset id → projects using it; `DELETE /api/assets/:id` answers 409 `in_use` unless `?force=1`            |
| POST   | `/api/uploads` `{ …, fingerprint }`                                              | content fingerprint (core `fingerprintPlan`); 200 `{ duplicate, asset }` when already in the library     |
| GET    | `/api/projects/:id/ass`                                                          | generated `.ass` for the preview (JASSUB)                                                                |
| GET    | `/api/music/sources` · `/search` · `/tracks/:id` · `/tracks/:id/preview`         | royalty-free music library, 10 s chorus previews (see `apps/server/src/music/README.md`)                 |
| POST   | `/api/music/suggest` · `/api/music/import`                                       | ranked suggestions (job `music.suggest`, trend-matched by default) · import a pick as an audio asset     |
| GET    | `/api/trends` · POST `/refresh` · `/ideas` · `/feedback` · PUT `/settings`       | trend engine; `/feedback` = thumbs up/down on topics/ideas (see `apps/server/src/trends/README.md`)      |
| GET    | `/api/trends/sounds/preview-info` · `/preview` · POST `/beats`                   | trending-sound beat grid; synced Deezer preview only with `TRENDS_SOUND_PREVIEW=1` (terms: music README) |
| GET    | `/api/assets/:id/matte?v=`                                                       | subject-matte proxy for the preview                                                                      |
| GET    | `/api/packs`                                                                     | → `{ index, manifests }`                                                                                 |
| GET    | `/api/packs/files/*`                                                             | LUTs, stickers, thumbs, fonts (immutable cache headers)                                                  |
| POST   | `/api/packs/sync`                                                                | trigger update now                                                                                       |
| WS     | `/api/events`                                                                    | stream of `ServerEvent` (zod in core); auth may be `?token=`; `{"type":"ping"}`→pong                     |

The server also serves `apps/web/dist` at `/` (SPA fallback) and, on plain HTTP, a pairing
landing page with the local CA download so phones can trust HTTPS and install the PWA.

### Job kinds → resource class

| kind                             | class      | notes                                                                                                                                                       |
| -------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| probe, waveform, thumbnails      | io / cpu   | fast, high priority                                                                                                                                         |
| proxy                            | gpu-encode | 540×960, H.264, GOP 15, AAC — instant scrubbing on phones                                                                                                   |
| export, preview                  | gpu-encode | AMF/NVENC/QSV → libx264/libx265/libsvtav1 fallback                                                                                                          |
| transcribe                       | ai         | whisper.cpp, word timestamps, cached per asset                                                                                                              |
| silence, scenes                  | cpu        | FFmpeg `silencedetect` / `scdet`                                                                                                                            |
| beats                            | cpu        | Beat This! neural beat/downbeat tracker (log-mel in a worker, ONNX), DSP fallback                                                                           |
| reframe                          | ai         | D-FINE people/objects + YuNet faces + saliency, speaker/group planner, spring camera (YuNet-only fast mode as fallback)                                     |
| matte                            | ai         | BiRefNet / MODNet subject matte → `matte.mkv` (FFV1, export) + `matte-proxy.mp4` (preview); cached on `asset.matte`                                         |
| highlights, copywriter, emphasis | ai         | local LLM (llama.cpp Vulkan, `src/ai/llm/`): best moments, hook/caption/hashtags, caption keywords                                                          |
| music.suggest                    | cpu        | royalty-free search, trend-matched ranking, BPM/chorus analysis of the best picks (`src/music`)                                                             |
| cover                            | gpu-encode | cover frame + title through the export pipeline → `<root>/covers/<projectId>.jpg` (+ 360-px `.thumb.jpg`)                                                   |
| assistant, translate, shorts     | ai         | `src/ai/assist/`: ask-to-edit plan (LLM → core `EditAction`s, keyword fallback; `mode: chat` → reel-chat `ChatIntent`s), caption translation, scored shorts |
| trends                           | ai         | daily trend refresh: free sources → ranking → LLM-generated live pack (`src/trends`), lowest priority                                                       |

## Web (`@reelforge/web`)

React 19 + Vite 8 + Tailwind 4 + Zustand/Immer + TanStack Query, `vite-plugin-pwa`.
Mobile-first (CapCut-style: preview on top, timeline below, tool bar at bottom); desktop gets
a three-pane layout and keyboard shortcuts.

```
src/main.tsx, src/app/       router, auth gate, realtime (WebSocket → query cache)
src/screens/                 Home, Pair, Settings, Exports, Share target
src/api/                     typed client (wire → UI shapes, e.g. /api/system), websocket
                             (reconnect), chunked resumable uploader
src/state/                   project store (Immer patches, undo/redo, autosave with revision),
                             selection, playhead, UI state
src/editor/                  Timeline (virtualised, pinch-zoom, snapping, magnetic main track),
                             Toolbar + panels (Edit, Audio, Text, Captions, Effects, Filters,
                             Adjust, Transitions, Stickers, Templates, AI), Inspector
src/preview/                 PreviewEngine (WebGL2 compositor, JASSUB overlay, WebAudio mix)
src/components/              design system primitives
```

Over a slow link (a phone on a relayed connection, ~120 ms per round trip) a start costs as few
round trips as possible: the page names Home's chunks and asks for the project list with them;
Home shows its last known lists (`api/persist.ts`) and a project opened before its last known
state (`api/projectCopy.ts`), and both are compared with the host behind the screen. The event
socket is probed on every wake and network change; when it had to be replaced, hanging requests
are sent again. The service worker downloads the app for offline use only while no screen is
loading (`app/background.ts`). Unpairing clears all of it except edits the host never received.
`bench/link.mjs` measures starts over such a link.

Preview engine interface (consumed by the editor):

```ts
createPreviewEngine(canvas: HTMLCanvasElement, opts: {
  mediaUrl(assetId: string, variant: 'proxy' | 'original'): string
  assUrl(projectId: string): string
  packFileUrl(path: string): string
  fonts: { family: string; url: string }[]
}): PreviewEngine

interface PreviewEngine {
  setProject(p: Project, assets: Record<string, Asset>): void   // cheap; diff internally
  seek(t: Us): void
  play(): void
  pause(): void
  readonly playing: boolean
  readonly time: Us
  on(event: 'time' | 'play' | 'pause' | 'ended' | 'waiting', cb: (t: Us) => void): () => void
  setQuality(q: 'auto' | 'low' | 'high'): void
  destroy(): void
}
```

## Networking & install

- HTTPS on `:8443` with a locally generated CA (installed once per phone from the pairing
  page) so the PWA is installable and can use service workers; HTTP `:8080` serves only the
  pairing landing page + CA and redirects everything else.
- Pairing: the host shows a QR code (URL + one-time 6-digit code). Scanning it on a phone
  pairs the device and opens the app; "Add to Home Screen" installs it.
- Remote access away from home: Tailscale (documented; detected and shown in Settings).
- `scripts/windows/install-autostart.ps1` registers a startup task and firewall rule.

## Trend packs

See `packages/core/src/packs.ts`. Packs live in this repo under `packs/` and are pulled by
every install (default every 6 h, and on demand). A pack bump is a normal PR: anyone can
contribute new caption styles, templates, LUTs, transitions and effects that are trending.
`scripts/build-packs.mjs` computes sha256/size for every file and regenerates `index.json`.

## Upgrade round: how the pieces connect

- **Trends ← LLM**: `startServer` passes `sharedLlm(paths)` (llama.cpp, lazy, 5 min idle unload)
  to the TrendsService, so the daily `trends` job writes new caption styles, hooks and
  templates into the live pack (ranking/remixes only when no model is installed). Non-LLM
  `ai` jobs (transcribe, reframe, matte) are wrapped in `exclusiveAi` so two big models never
  share the 16 GB.
- **Trending → Auto Edit**: "Make this reel" opens `/?autoedit=1&topic=…&vibe=…`
  (`apps/web/src/lib/trends.ts`).
- **Auto Edit ← music/beats/trends**: `music.suggest` (`order: 'trend'`) → `/api/music/import`
  (beats, downbeats, chorus) → core `insertMusicClip` inside `assembleAutoEdit`; cuts on bars
  when the downbeats are clear; the newest generated caption style/text preset matching the
  vibe wins (`trendBoosts`).
- **Music ← trends**: the music service ranks against `TrendsService.soundProfiles()`.

## Testing

| Layer               | Where                              | What                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit + property     | `packages/core/test`               | ops, invariants, ASS, compiler graph snapshots                                                                                                                                                                                                                                                                                                                |
| Integration         | `apps/server/test`                 | real FFmpeg renders (ffprobe'd), media jobs, whisper.cpp on SAPI speech, YuNet reframe, HTTP/WebSocket API, pairing, certificates — gated on the tool being present, with the reason printed                                                                                                                                                                  |
| Component           | `apps/web/test`, `apps/web/src/**` | React components, stores, preview engine (happy-dom)                                                                                                                                                                                                                                                                                                          |
| E2E, mocked API     | `apps/web/e2e/timeline.spec.ts`    | timeline gestures on touch and mouse, 200-clip frame budget (`test:e2e:ui`)                                                                                                                                                                                                                                                                                   |
| E2E, real stack     | `apps/web/e2e/*.spec.ts`           | production build served by the real server on test ports and a fresh data dir; Pixel 9, iPhone 16 (WebKit) and desktop Chrome: pairing, upload → proxy → timeline → export → download                                                                                                                                                                         |
| E2E, full flow (AI) | `apps/web/e2e/full-flow.spec.ts`   | with `RF_E2E_TOOLS_DATA` (a bootstrapped data dir): lavfi clips + SAPI speech + music → split/trim, text preset, transition, LUT → whisper captions → silence removal → beat sync → 1080p GPU export; asserts 1080×1920, duration, AAC, -14 ±1.5 LUFS and burned-in captions/text by pixel statistics, and that the WebGL preview paints frames while playing |

A real-device pass (`apps/web/e2e/android`, `test:e2e:android`) drives an attached Android
phone's Chrome over adb + CDP (one tab, no attach to the owner's other tabs): pairing, upload,
WebCodecs preview measured through `window.__rfPreviewStats` (first frame, seek latency, fps,
stalls, pixels), touch trim/reorder/pinch, export, installability. It skips with the reason
when no unlocked device is attached.

Wall-clock budget tests (`apps/server/test/*.perf.test.ts`) run strictly on a developer
machine and are skipped with the reason printed when `CI` is set (shared runners are 2–30×
slower for unrelated reasons); `RF_PERF=1` runs them anyway. Hardware paths are probed, not
assumed: GPU-only checks skip with the reason on hosts without the device, and
`REELFORGE_HWACCEL=off` / `=broken` run the suites with hardware decode turned off / failing
at run time (exercising the software retry).

Global setup generates every fixture (FFmpeg lavfi, Windows SAPI for speech); no binary
fixtures are committed. Playwright stops the web server only after global teardown, so the
run's data dir (with the server's open SQLite files) is swept by the next run instead.

## Performance

Measured numbers for the reference host are in the README (export, proxies, transcription,
cold start, bundle size, timeline frame time) and in the subsystem READMEs
(`apps/server/src/ai/README.md`, `apps/web/src/preview/README.md`).
