# Trend engine (`src/trends`)

Keeps ReelForge's trends current 24/7 on the host, for free: no paid APIs, no cloud AI,
no accounts beyond optional free keys. Every 10 minutes it reads the public trend signals
that are due (per country) and re-ranks without an LLM; once a day (and for items that just
turned Rising) it re-ranks every pack item, generates new caption styles, hook presets and
templates, and publishes them as the local `trending-live` pack plus the data behind the
**Trending Now** screen.

```
sources/*  ──►  extract.ts  ──►  rank.ts ─────────────► packs overlay (live trendScores)
 (cached,        signals:         every item's score
  polite HTTP)   topics, sounds,
                 formats, looks,  generate.ts
                 caption cues,     remix (no LLM) + LLM specs ─► catalogue.ts compilers
                 hashtags                                          │
                                  livepack.ts  ◄──────────────────┘
                                   merge/carry · dedupe · localise refs · validate
                                   (zod + scripts/lib-packs/validate.mjs) · thumbnails
                                   (scripts/lib-packs/thumbs.mjs) · atomic pointer swap
                                   │
                                   ├─► <data>/packs/local/<v-…>/trending-live  (served)
                                   └─► publish.ts (optional, gh → PR on `trends`)
```

## Sources

Every source is fetched **per configured region** (`TRENDS_REGIONS`, default `IE,GB,US`
weighted 0.5/0.3/0.2) when it has regional data, else once ("GLOBAL"), each on its own cadence.
Every source can be switched off in **Settings → Trends**; opt-in sources start off.

| Source                   | Endpoint                                                                 | Key                           | Gives                                           | Cadence |
| ------------------------ | ------------------------------------------------------------------------ | ----------------------------- | ----------------------------------------------- | ------- |
| Google Trends            | `trends.google.com/trending/rss?geo=IE` (public RSS)                     | none                          | rising searches, traffic, headlines             | 1 h     |
| Google News              | `news.google.com/rss/headlines/section/topic/ENTERTAINMENT?gl=IE…`       | none                          | pop-culture headlines                           | 1 h     |
| Bluesky trending         | `public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends` (global)         | none                          | topics, post counts, category (politics → drop) | 1 h     |
| Mastodon                 | `mastodon.social/api/v1/trends/tags` (global)                            | none                          | hashtags with 7-day use history (velocity)      | 3 h     |
| Reddit creator subs      | `oauth.reddit.com/r/<sub>/top?t=day` (app-only OAuth, global)            | free app id                   | creator chatter: formats, caption cues          | 3 h     |
| YouTube most popular     | Data API v3 `videos?chart=mostPopular&regionCode=IE` (+ Music category)  | free API key                  | titles, tags, hashtags, formats, songs          | 6 h     |
| Apple Music              | `rss.marketingtools.apple.com/api/v2/ie/music/most-played/25/songs.json` | none                          | trending songs + genres + song links            | 12 h    |
| Deezer chart             | `api.deezer.com/chart/0/tracks`, `/track/<id>` (global)                  | none                          | trending songs + tempo where known              | 12 h    |
| kworb Spotify daily      | `kworb.net/spotify/country/ie_daily.html`                                | none                          | per-country chart, Δposition, Δstreams/day      | 24 h    |
| Wikipedia most read      | Wikimedia `metrics/pageviews/top-per-country/IE/all-access/…` (CC0 data) | none                          | what the country reads about                    | 24 h    |
| Last.fm                  | `geo.getTopTracks&country=Ireland`, `track.getTopTags`                   | free key `LASTFM_API_KEY`     | weekly regional chart; genre/mood tags          | 24 h    |
| Pinterest Trends         | `api.pinterest.com/v5/trends/keywords/GB+IE/top/growing`                 | `PINTEREST_TOKEN`             | growing aesthetics/recipes/outfits + growth     | 24 h    |
| Instagram Reels roundup  | SocialPilot weekly post via WordPress REST `/wp-json/wp/v2/posts?slug=…` | none                          | Reels audio (link, stage, mood, count), formats | 24 h    |
| Instagram trending audio | Graph API `ig_audio?audio_type=music` (account region) — **opt-in**      | `INSTAGRAM_TOKEN` + user      | the audio Reels itself treats as trending       | 3 h     |
| TikTok songs — opt-in    | `tokchart.com/tiktok-trending-songs/uk` (JSON-LD; US, CA, AU…)           | none                          | top-10 TikTok songs per country (no IE chart)   | 24 h    |
| TikTok hashtags — opt-in | `tokchart.com/tiktok-trending-hashtags` (JSON-LD, global)                | none                          | trending hashtags (Latin script only)           | 24 h    |
| Shazam — opt-in          | `shazam.com/services/charts/csv/top-200/ireland`                         | none                          | what people identify (leads streaming charts)   | 24 h    |
| X trends — opt-in        | `trends24.in/ireland/` (hourly cards → climb)                            | none                          | X topics + hashtags, tweet counts               | 3 h     |
| X trends (API) — opt-in  | `api.x.com/2/trends/by/woeid/<woeid>`                                    | `X_BEARER_TOKEN` (paid)       | X topics + hashtags, tweet counts               | 3 h     |
| GetSongBPM (enrichment)  | `api.getsong.co/search` (per new song)                                   | free key `GETSONGBPM_API_KEY` | tempo + key for "sounds like"                   | 90 d    |
| Calendar (built in)      | —                                                                        | —                             | seasonal moments (always available)             | —       |

Every source is a `TrendSource` (`types.ts`: `ttlMs`, `regional`, `optIn`, `credit`) and is
tested against recorded responses in `test/trends/fixtures`: kworb, Google Trends IE,
Wikipedia IE, Google News, Bluesky and Mastodon are trimmed live recordings (26–28 Nov 2026);
YouTube, Reddit, Last.fm, GetSongBPM, Pinterest and Instagram are samples in the documented
response shape because live calls need keys. `RF_LIVE_TRENDS=1 pnpm --filter
@reelforge/server exec vitest run test/trends/sources.test.ts` runs a live smoke test of every
keyless source for IE, GB and US.

### Terms of service and politeness

- On by default: only official feeds/APIs and sites whose robots.txt and terms allow it.
- **Opt-in, off by default, because their terms forbid automated reading** (checked 1 Dec
  2026; each says so in Settings → Trends, and switching one on is the owner's call):
  Tokchart (TikTok songs/hashtags; robots.txt allows, terms forbid "scraping the website";
  its paywalled numbers are never read, only the free JSON-LD names), trends24 (X trends;
  terms: "You shall NOT scrape…"), Shazam (robots.txt allows the CSV path, but shazam.com
  falls under Apple's website terms, which bar robots). When on: one page per country a day
  (3 h for X), cached, ≥ 1 s per host, backoff, generic User-Agent.
- **Not implemented**: TikTok Creative Center (its data API needs signed requests and ToS
  §4.5 forbids automated extraction), Threads (robots.txt: automated collection prohibited
  without written permission), getdaytrends (terms forbid mass extraction; trends24 covers
  X), YouTube Charts, Billboard and Spotify Viral 50. Spotify chart data comes from kworb.
- **Instagram Reels roundup** (SocialPilot): robots.txt allows the blog and the WordPress
  API and its terms have no clause against automated reading. One request a day, credited;
  a roundup older than three weeks is ignored. Its "Stage: Rising" label makes the sound
  Rising; mood words become the sound's tags.
- **X API** is billed per request, with a separate request for each configured country.
- **kworb**: unofficial (numbers are Spotify's). robots.txt is `Allow: /` and the FAQ says
  "feel free to use the data". One page per country per day, names and ranks only, credited
  in the UI; stop if asked.
- **Deezer** (terms risk): the ToU updated 27 Oct 2026 reserve API access for "expressly
  selected and approved" developers and non-commercial use. ReelForge keeps ~11 requests a
  day, links to Deezer, never downloads audio, and treats Deezer as replaceable (kworb/Last.fm
  for charts, GetSongBPM for tempo). Switch it off in Settings if you prefer.
- **Last.fm, Jamendo API**: free for non-commercial use. A single-user, self-hosted MIT app is
  fine; a hosted or paid edition would need agreements. Last.fm is credited in the UI.
- **GetSongBPM** requires a visible backlink: the Trending screen credits it (with a link to
  getsongbpm.com) whenever the key is set, and this README links it:
  [GetSongBPM](https://getsongbpm.com).
- **Google News** is a public feed for personal readers: headlines with links only, at most
  hourly per region, filtered to reel-worthy topics.
- **YouTube** policies: attribution (credited), and stored API data is deleted after 30 days
  (the snapshot store prunes everything older than 30 days).
- **Instagram trending audio** (owner decision, off by default): needs your own Business or
  Creator account linked to a Facebook Page and a token with `instagram_basic` +
  `instagram_content_publish`. App Review is probably not needed while only your own account
  (with a role on your Meta app) uses it — verify. Names, artists and on-platform links only:
  `download_url` is never requested or stored and the responses skip the disk cache. Turn it on
  in Settings → Trends after setting `INSTAGRAM_TOKEN` and `INSTAGRAM_USER_ID`.
- Reddit blocks anonymous JSON/RSS since 2025 (HTTP 403/429); the source therefore uses the
  official Data API with a free "script" app.
- `http.ts`: descriptive User-Agent (Wikimedia's policy), disk cache with TTL, ETag /
  Last-Modified revalidation, ≥ 1 s between requests to one host, exponential backoff honouring
  `Retry-After` on 429/5xx, no retries on other 4xx, and the last good copy is used when a
  source is down. API keys never reach cache file names or logs.

### Platforms

Sources that speak for a social platform carry `platform` (`tiktok`, `instagram`, `x`,
`youtube`; table in `sources/platforms.ts`). Extraction tags each signal with the platforms
of the sources that reported it, so Trending shows "Trending on TikTok" or, when the item is
Rising, "Rising on Instagram". Blended ranking favours songs on several charts, so
`platform-mix.ts` keeps each platform's best sound and topic on screen. Trending shows "Last
updated <time> · <N> sources" (newest successful fetch, sources answering) and Settings →
Trends lists each source's last success, items, error and terms note.

## Freshness: fetch, re-rank, generate

```
every 10 min ── fetchDue ── sources whose cadence is up (per region) ──► snapshots.sqlite
             └─ rerank (no LLM) ── extract per scope (ALL + each region) ─ reel filter ─ niches
                                 ─ enrich sounds (GetSongBPM/Last.fm, cached weeks)
                                 ─ lifecycle + decay ─ pack scores (overlay) ─ state.json
             └─ daily full run at TRENDS_HOUR, or one micro-run for a new Rising item (jobs)
```

- **Snapshot store** (`snapshots.ts`, `<data>/trends/snapshots.sqlite`, its own file so the
  app database's migrations are untouched): raw batches (3 days, always the newest per
  source/region so a restart re-ranks offline), per-item chart history `(source, region,
item_key, rank, value, fetched_at)`, hourly signal ranks per scope and first/last-seen —
  all pruned after 30 days.
- **Reel filter** (`classify.ts`): topics about politics, conflict, crime, deaths/disasters,
  injuries, shopping deals, finance, weather alerts and lotteries are dropped (Bluesky's own
  `politics` category too); sports fixtures stay at 0.6× weight. Dropped topics are listed in
  `state.filtered` for debugging.
- **Niches**: fitness, food, travel, fashion, tech, comedy, beauty, gaming, music, lifestyle,
  from keyword lexicons and source categories (a topic that is a charting artist is music).
  Settings → Trends → My niches boosts those topics 1.6× ("For you"); `?niche=` filters.
- **Thumbs up/down** (`feedback.ts`): on a topic row or its reel idea. Votes live in the
  trend state (`state.feedback`, one per topic, newest 200, saved through the same serialised
  `#save`). A thumbs-down hides the topic and its idea from the summary (every region), from
  the daily run's prefetched ideas and from micro-runs until it is cleared, and lowers its
  niches a little (−0.4 per vote); a thumbs-up raises them (+1). Each vote loses half its
  weight every 30 days (ups older than 200 days are dropped; downs stay until cleared). Per
  niche, affinity = tanh(Σ / 2) ∈ (−1, 1) — one fresh thumbs-up ≈ 0.46 — and a topic's
  ranking factor is 1 + 0.35 × its best niche's affinity (×0.65 … ×1.35), on top of the 1.6×
  for Settings niches. It reorders "For you" (topics and hashtags, no niche filter), marks
  topics with affinity ≥ 0.3 `forYou`, and picks which of the shown top 20 topics get ideas
  written ahead by the daily run (`PREFETCH_IDEAS`, same order). Bounded and decaying, so one
  tap nudges the feed rather than taking it over.
- **Lifecycle** (`lifecycle.ts`): New (first seen < 24 h, < 2 sources), Rising (rank up ≥ 5 in
  ~24 h and not falling, or a source reports ≥ +10 %/day or a ≥ 5-place climb), Peaking (top
  10, ≥ 24 h, flat), Fading (down ≥ 5, falling 3 snapshots, or ≤ −10 %/day), else Steady.
  Score = weight × lifecycle bonus (rising 1.35 … fading 0.7) × confirmation (≥ 2 sources
  1.15) × region weight. Items that left every source decay with half-lives of 2 days
  (topics), 10 days (sounds) and 8 days (formats/looks) and drop below 0.05.
- **Formats expire**: pack templates may carry `expiresAt` (formats saturate in 3–4 weeks);
  past it their score cools to 70 % — still usable, no longer pushed.

## Ranking (works without an LLM)

`rank.ts` matches each pack item's name, tags and description against the signals
(formats ×1.2, aesthetics/caption cues ×1, hashtags ×0.8, topics ×0.5) and computes
`score = clamp(base × 0.9 + (1 − e^(−match)) × 25)` from the item's _shipped_ score, so runs
never compound and unmatched items only cool off by 10 %. Scores are applied as an overlay
(`PacksService.setOverlay`): the hash-verified synced packs are never modified.

## Generation

- **Beat remixes** (always, no LLM): the best-matching existing templates are re-cut on the
  tempo of today's top sounds (whole beats per slot) with `musicHint` = sound name + BPM.
  Tempo comes from Deezer when known, else the genre's typical tempo (`bpm.ts`).
- **LLM** (when `LlmPort.available()`): four short calls (caption styles, hook text presets,
  templates, hashtags) plus one for reel ideas. The model fills closed-vocabulary _specs_
  (`catalogue.ts`: shipped fonts, catalogue refs, slots in beats, transitions by name) that
  are compiled to schema-valid items; unknown fonts/refs snap to safe defaults; invalid
  items are skipped individually. JSON Schemas are passed for constrained decoding.
- **Reel ideas** for the top topics ("For you" order, hidden topics skipped): LLM-written
  (hooks, shot list, caption, hashtags, suggested template) or, without an LLM, hook formulas
  plus the best-matching template. `POST /api/trends/ideas` answers any other topic on demand
  (cached).

The LLM port (`llm-port.ts`) is implemented by `src/ai/llm`; `startServer({ llm })` wires
it. Until then the engine runs ranking + remixes + fallback ideas.

## The live pack

`livepack.ts` builds `trending-live` (version = date, `2026.11.20`): today's items first
(tagged `new` → "New today" badge), items from the last 14 days carried, max 24 per
collection. Items it borrows from the monthly trend pack (animations, effects, LUT looks,
hook presets) are copied in, because trend packs may only depend on themselves and
`essentials`. Validation = core zod schemas + `validatePacks` (refs, fonts/weights libass
can match, animation shapes, transition timing) + sanity rules (3–90 s templates,
≥ 200 ms slots, text length); failing or duplicate items are dropped with a reason
(`state.dropped`). Thumbnails are rendered with the build tool's FFmpeg/libass code at
concurrency 2. The pack is staged, then `packs/local/active.json` is swapped atomically.
The export pipeline resolves `trending-live/…` refs through the same pointer.

## Scheduling, resources and the LLM budget

- Fetching and re-ranking run in the server process on every 10-minute tick (a few small
  HTTP requests at most, then milliseconds of ranking). No model is touched.
- **Daily full run** (`trends` job, `ai` resource class, priority 200, preemptible): at
  startup (after 90 s) when the last run is older than 24 h, and daily at `TRENDS_HOUR`
  (default 04:00), only when no export or AI job is queued or running. Remixes + structured
  LLM calls: caption styles ∥ hook presets ∥ hashtags, then **one call per template** (3,
  each built for a different top format/aesthetic/topic; they wait for the new hook and
  caption refs), plus **one reel-idea call per top topic** (3; it used to write 8). The
  calls are asked together on the multi-slot LLM instance (`sharedBatchLlm`, 4 slots), so
  the iGPU decodes several answers at once (aggregate throughput 1 → 4 streams: 6.5 → 16.5
  tok/s, `llama-batched-bench`); the model loads while the sources download. All answers
  are compact JSON (see ../ai/llm/README.md). A failed attempt is retried at most hourly.
  Benchmarks: `bench/trends-daily.ts` (the whole run on live sources, private data dir) and
  `bench/trends-llm.ts` (LLM stage only, fixtures).
- **Micro-runs** (same job kind, `{ mode: 'micro' }`): when an item in the owner's top region
  turns **Rising** and nothing was generated for it yet, one LLM call writes one template
  spec, three hooks and one caption style for it (plus a rule-based beat remix for a sound).
  At most **3 a day**, **2 h apart**, never the same trend within 72 h, never while the daily
  run is stale or other AI/export work is waiting. Without a model, micro-runs still remix
  rising sounds and write template-based ideas.
- **Lazy hooks**: any other topic's hooks are written when its card opens (`POST
/api/trends/ideas`, cached).
- Manual: Settings → Trends → Refresh now, or pull-to-refresh on Trending (refetches every
  source, accepting cached copies up to an hour old).

## Publishing (optional)

`PUBLISH_TRENDS=github` (plus the Settings toggle) commits the pack to the `trends` branch
of `PUBLISH_TRENDS_REPO` (default: the repo packs are pulled from) and opens or refreshes a
PR, through the owner's existing `gh` login and the Git Data API — the server's checkout is
never touched, ref updates are fast-forward only (`force: false`).
`PUBLISH_TRENDS_MODE=main` pushes to main instead. Maintainers run
`node scripts/build-packs.mjs` on the PR to index the pack.

## Configuration

| Env                                           | Default           | Meaning                                      |
| --------------------------------------------- | ----------------- | -------------------------------------------- |
| `TRENDS`                                      | `true`            | enable the scheduler                         |
| `TRENDS_REGIONS`                              | `IE,GB,US`        | countries (`IE:0.5,GB:0.3,US:0.2` weights)   |
| `TRENDS_REGION`                               | —                 | legacy single country (used when no REGIONS) |
| `TRENDS_HOUR`                                 | `4`               | local hour of the daily run                  |
| `YOUTUBE_API_KEY`                             | —                 | enables YouTube                              |
| `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET`   | —                 | enables Reddit                               |
| `LASTFM_API_KEY`                              | —                 | enables Last.fm charts + tags                |
| `GETSONGBPM_API_KEY`                          | —                 | tempo/key enrichment (backlink shown)        |
| `PINTEREST_TOKEN`                             | —                 | enables Pinterest Trends                     |
| `INSTAGRAM_TOKEN` / `INSTAGRAM_USER_ID`       | —                 | Instagram trending audio (then opt in in UI) |
| `X_BEARER_TOKEN`                              | —                 | official X trends (paid; then opt in in UI)  |
| `PUBLISH_TRENDS`                              | off               | `github` enables auto-publish                |
| `PUBLISH_TRENDS_MODE` / `PUBLISH_TRENDS_REPO` | `pr` / packs repo | publish target                               |

## HTTP API

- `GET /api/trends?region=IE&niche=food` → topics / formats / aesthetics / hashtags (each with
  `lifecycle`, `velocity`, `rankDelta`, `growth`, `niches`, `forYou`, `vote`), `rising`, sounds
  (name, artist, BPM, key, tags, lifecycle, velocity, link to the real song), generated items,
  ideas, `feedback` (`votes: [{ topic, vote, at }]`, `affinity: { niche: -1..1 }`), per-source
  status (regions, next fetch, off/opt-in, credit), `credits`, `regions`, `niches`,
  `llmBudget`, settings. `region` defaults to the blend of all regions; topics hidden with a
  thumbs-down and their ideas are left out.
- `POST /api/trends/refresh` → `202 { jobId }` (joins a running refresh).
- `POST /api/trends/ideas { topic }` → reel idea (written on demand, cached).
- `POST /api/trends/feedback { topic, vote: 'up' | 'down' | 'clear' }` → `{ votes, affinity }`
  (thumbs up/down on a topic or its idea; `clear` takes it back).
- `PUT /api/trends/settings { autoPublish?, niches?, disabledSources?, enabledOptIn? }`
  (partial).

## "Sounds like" (music)

Trend side = metadata only (chart genre, Last.fm tags, GetSongBPM tempo/key, Deezer BPM, the
genre's typical tempo); library side = the host analysis of royalty-free tracks (Openverse,
ccMixter, Jamendo with `order=popularity_week` and the trend tempo's `speed` class). See
`music/rank.ts`: style words 0.35, beat-grid tempo fit (±4 % or half/double) 0.25, energy
0.15, key compatibility (same, relative, Camelot neighbour) 0.10. CLAP audio-text embeddings
were evaluated and not shipped yet: see the result notes (needs a RoBERTa tokenizer and the
HTSAT mel front-end in TypeScript plus a 120–600 MB model under `~/.reelforge/models/clap`).
Music stays royalty-free (CC0/PDM/BY) and never AI-generated; real trending songs are shown by
name with a link to open them.

## Measured (ThinkPad T15, Ryzen 7 PRO 8840U)

See the result table in the PR / `docs` for the latest numbers; reproduce with
`pnpm --filter @reelforge/server exec node test/trends/bench.ts`.
