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

ReelForge follows what is trending on **Instagram Reels, TikTok and X** only. Generic news
and search feeds (Google Trends, Google News, Wikipedia most-read, Bluesky, Mastodon) were
dropped in Dec 2026: what they surfaced was mostly news (deaths, politics, results), which
is not something to make a reel about. Music charts stay, but only as a signal for which
sounds are trending (their items never become topics or hashtags). YouTube, Reddit and
Pinterest are kept as opt-in sources, off by default.

Every source is fetched **per configured region** (`TRENDS_REGIONS`, default `IE,GB,US`
weighted 0.5/0.3/0.2) when it has regional data, else once ("GLOBAL"), each on its own cadence.
Every source can be switched off in **Settings → Trends**; opt-in sources start off.

| Source                     | Platform  | Endpoint                                                                 | Key                           | Gives                                                   | Default  | Cadence |
| -------------------------- | --------- | ------------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------- | -------- | ------- |
| Instagram Reels roundup    | Instagram | SocialPilot weekly post via WordPress REST `/wp-json/wp/v2/posts?slug=…` | none                          | Reels audio (link, stage, mood, count), formats         | on       | 24 h    |
| TikTok trends roundup      | TikTok    | SocialPilot weekly post via WordPress REST (`slug=tiktok-trends`)        | none                          | formats/challenges, sounds (link, stage), moments, tags | on       | 24 h    |
| Instagram trending audio   | Instagram | Graph API `ig_audio?audio_type=music` (account region)                   | `INSTAGRAM_TOKEN` + user      | the audio Reels itself treats as trending               | opt-in   | 3 h     |
| X trends (API)             | X         | `api.x.com/2/trends/by/woeid/<woeid>`                                    | `X_BEARER_TOKEN` (paid)       | X topics + hashtags, tweet counts                       | opt-in   | 3 h     |
| X trends (trends24)        | X         | `trends24.in/ireland/` (hourly cards → climb)                            | none                          | X topics + hashtags, tweet counts                       | opt-in   | 3 h     |
| TikTok songs (Tokchart)    | TikTok    | `tokchart.com/tiktok-trending-songs/uk` (JSON-LD; US, CA, AU…)           | none                          | top-10 TikTok songs per country (no IE chart)           | opt-in   | 24 h    |
| TikTok hashtags (Tokchart) | TikTok    | `tokchart.com/tiktok-trending-hashtags` (JSON-LD, global)                | none                          | trending hashtags (Latin script only)                   | opt-in   | 24 h    |
| kworb Spotify daily        | sounds    | `kworb.net/spotify/country/ie_daily.html`                                | none                          | per-country chart, Δposition, Δstreams/day              | on       | 24 h    |
| Apple Music                | sounds    | `rss.marketingtools.apple.com/api/v2/ie/music/most-played/25/songs.json` | none                          | trending songs + genres + song links                    | on       | 12 h    |
| Deezer chart               | sounds    | `api.deezer.com/chart/0/tracks`, `/track/<id>` (global)                  | none                          | trending songs + tempo where known                      | on       | 12 h    |
| Last.fm                    | sounds    | `geo.getTopTracks&country=Ireland`, `track.getTopTags`                   | free key `LASTFM_API_KEY`     | weekly regional chart; genre/mood tags                  | with key | 24 h    |
| Shazam                     | sounds    | `shazam.com/services/charts/csv/top-200/ireland`                         | none                          | what people identify (leads streaming charts)           | opt-in   | 24 h    |
| YouTube most popular       | YouTube   | Data API v3 `videos?chart=mostPopular&regionCode=IE` (+ Music category)  | free API key                  | titles, tags, hashtags, formats, songs                  | opt-in   | 6 h     |
| Reddit creator subs        | —         | `oauth.reddit.com/r/<sub>/top?t=day` (app-only OAuth, global)            | free app id                   | creator chatter: formats, caption cues                  | opt-in   | 3 h     |
| Pinterest Trends           | —         | `api.pinterest.com/v5/trends/keywords/GB+IE/top/growing`                 | `PINTEREST_TOKEN`             | growing aesthetics/recipes/outfits + growth             | opt-in   | 24 h    |
| GetSongBPM (enrichment)    | sounds    | `api.getsong.co/search` (per new song)                                   | free key `GETSONGBPM_API_KEY` | tempo + key for "sounds like"                           | with key | 90 d    |
| Calendar (built in)        | —         | —                                                                        | —                             | seasonal moments (always available)                     | on       | —       |

Every source is a `TrendSource` (`types.ts`: `ttlMs`, `regional`, `optIn`, `credit`) and is
tested against recorded responses in `test/trends/fixtures`: kworb and the SocialPilot posts
are trimmed live recordings (Nov–Dec 2026); YouTube, Reddit, Last.fm, GetSongBPM, Pinterest,
Instagram and the X API are samples in the documented response shape because live calls need
keys. `RF_LIVE_TRENDS=1 pnpm --filter @reelforge/server exec vitest run
test/trends/sources.test.ts` runs a live smoke test of every keyless source for IE, GB and US.

### What could not be accessed legally (and the proxies used)

- **TikTok** has no public trend feed. The Creative Center's data API needs signed requests
  and TikTok's terms (§4.5) forbid automated extraction; the Research API is for academic
  researchers. **Proxy, on by default:** SocialPilot's weekly "TikTok Trends" roundup
  (editors who watch the Creative Center and the in-app charts), labelled "TikTok trends
  via SocialPilot" in the UI. Tokchart's free charts are opt-in only (its terms forbid
  scraping).
- **Instagram** has no public trending feed. The official Graph API audio endpoint works with
  the owner's own Business/Creator account (opt-in). **Proxy, on by default:** SocialPilot's
  weekly "Instagram Reels Trends" roundup, labelled as such.
- **X** has no free trends endpoint. The official API (`X_BEARER_TOKEN`) is billed per
  request (opt-in). trends24 mirrors X's trends for free but its terms forbid automated
  retrieval (opt-in, the owner's call). No editors' weekly X roundup exists that is not news;
  with neither switched on, X contributes nothing.
- **Threads** (robots.txt: automated collection prohibited without written permission),
  getdaytrends (terms forbid mass extraction), YouTube Charts, Billboard and Spotify Viral 50
  are not implemented.

### No news: rules, then the LLM

1. **Rules** (`classify.ts`, every 10-minute re-rank): topics about deaths and obituaries
   ("x has died", "rip …", tributes), politics and elections, war, disasters, crime and court
   cases, celebrity gossip (divorces, feuds, scandals), injuries, sports results and fixtures,
   business news, deals, finance, weather alerts and lotteries are dropped; hashtags are
   searched inside the word (`#ripmatthewperry`, `#electionnight`, `#prayforjapan`).
   X is news-heavy, so a topic or hashtag from X counts only when it names creator content
   (a challenge, dance, meme, sound, aesthetic, format…); a bare trending name there is
   almost always a story. Curated creator roundups are judged by their title alone.
2. **LLM screen** (`screen.ts`, daily run, when a model is installed): the top 40 topics and
   hashtags the rules let through are sent to the local model in short structured calls
   (closed list of reasons: `creator`, `death`, `politics`, `disaster`, `crime`,
   `celebrity-news`, `sports-result`, `business-news`, `other-news`). Verdicts are cached in
   the trend state for 30 days, so the 10-minute re-ranks apply them without the model, and
   the ideas, presets and templates of the same run are written from the screened feed.

Dropped items are listed in `state.filtered` with the reason (`llm:<why>` for the model's).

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
- **Instagram Reels and TikTok roundups** (SocialPilot): robots.txt allows the blog and the
  WordPress API (it disallows only `/wp-admin/` and search; re-checked 9 Dec 2026) and the
  terms have no clause against automated reading. One request a day each, credited; a
  roundup older than three weeks is ignored. Their "Stage: Rising" / "Momentum: Rising"
  labels make an item Rising; mood words become the sound's tags. Only names, short
  descriptions, hashtags and on-platform links are kept, never the articles.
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
- **Reel filter** (`classify.ts` rules, plus the LLM's cached verdicts from `screen.ts`): no
  news, see "No news: rules, then the LLM" above. A sports _format_ (a skills challenge)
  stays at 0.6× weight. Dropped topics are listed in `state.filtered` for debugging.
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
  (default 04:00), only when no export or AI job is queued or running. First **one screening call** (the top 120 topics and hashtags, cached 30 days)
  drops news the rules missed, then remixes + structured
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
