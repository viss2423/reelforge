# Automatic music

Three layers, all free and local-first. Trending Instagram/TikTok sounds are copyrighted and
are **never** downloaded or embedded; templates only carry a text `musicHint` that the editor
shows with a copy button ("Trending sound to add when posting").

```
POST /api/music/suggest ─► job music.suggest (cpu) ─► MusicService.suggest
   search sources (day cache) ─► rank ─► download + analyse the best few ─► re-rank
POST /api/music/import  ─► download once, analyse once ─► Asset { music: licence, beats, section }
core insertMusicClip    ─► trim to reel, enter at chorus, fades, beat markers, duck under speech
```

## 1. Royalty-free library

The app reads these lists and fetches the songs itself; nobody handles a file. Songs counted on
25 December 2026, after licence, rights and length checks (7,138 different songs in all, by about
850 artists; it was 1,396 from two sources before):

| Source                       | Songs      | Newer than 12 months | What it is good for                                                      | How it is asked                                                  |
| ---------------------------- | ---------- | -------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Wikimedia Commons            | 3,061      | 0                    | every genre (it mirrors the Free Music Archive), ragas, Rabindra Sangeet | 1 request at a time, weekly; 2 downloads at once                 |
| Incompetech                  | 1,374      | 1                    | instrumentals for every mood                                             | one list, twice a day                                            |
| Netlabels (Internet Archive) | 1,210      | 0                    | house, techno, hip hop, dub                                              | 1 request a second, each record once                             |
| Open Audio                   | 827        | 1                    | rock, soundtrack, hip hop, chiptune                                      | 80 requests a week (10,000 a day allowed)                        |
| Audius                       | 675        | 49                   | current lo-fi, house, hip hop, trap                                      | 4 requests a second; charts and new songs daily, the rest weekly |
| Scott Buckley                | 267        | 16                   | cinematic, piano; a new piece every month                                | 6 requests a day                                                 |
| Openverse                    | on request |                      | only when the lists above have fewer than six songs                      | 10 searches a day are allowed; kept for a week                   |
| Jamendo                      | off        |                      | see "A free key" below                                                   | on request only, never in the background                         |
| Artists' own sites           | 10         | 0                    | Hindi songs with a voice, two bhangra pieces                             | only when searched for, with a note about claims                 |

Policy (`licence.ts`): CC0, Public Domain Mark and CC BY are accepted. **NC** (forbids
sponsored/monetised posts), **ND** (syncing is an adaptation) and **SA** (the reel would have to
be share-alike) are rejected, as is anything unparseable. CC BY tracks store a TASL credit line
(`attribution`) on the asset; the editor shows all used credits in the export dialog as one
copyable caption line (`musicCredits` in core).

`sources/screen.ts` is the same for every source: no remixes, covers, songs credited to somebody
else, generated music (the uploader's profile on Audius is read too), sample packs, talk or noise. A Commons file whose licence nobody has reviewed
is taken only when it names its page on the Free Music Archive, where artists set the licence
themselves.

### Every catalogue looked at (December 2026)

Taken only when the licence of the songs **and** the terms of the site allow an app to fetch them for
a video that may be sponsored.

| Catalogue                                                                      | Decision              | Why                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Wikimedia Commons](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use) | **added**             | "Reuse of content that we host is welcome"; documented API; its [robot policy](https://wikitech.wikimedia.org/wiki/Robot_policy) asks for "a total concurrency of at most 2"                                                                         |
| [Open Audio](https://open.audio) (Funkwhale)                                   | **added**             | "Any content uploaded to this pod must be permissively licensed … No AI content, even included in mixes"; open API with published quotas                                                                                                             |
| [Internet Archive](https://archive.org/about/terms), netlabels                 | **added**             | access is "for scholarship and research purposes only", but for Creative Commons material "you may use the content according to the terms and conditions of the applicable license"; [bots are documented](https://archive.org/developers/bots.html) |
| Internet Archive, open uploads                                                 | no                    | anybody uploads anything there; the licence box says little about who owns the song                                                                                                                                                                  |
| [Scott Buckley](https://www.scottbuckley.com.au/library)                       | **added**             | "free for use in any project (including commercial) as long as I'm credited"                                                                                                                                                                         |
| Audius                                                                         | **deeper**            | CC BY and CC0 uploads only, about one in a hundred. The network's own Open Music License does not expressly grant use in videos, so songs under it are not used. Its API terms (PDF) could not be read: the server refused (403)                     |
| [Incompetech](https://incompetech.com/music/royalty-free/faq.html)             | **kept**              | CC BY 4.0, "for YouTube videos? Yes"; publishes its list as one JSON file                                                                                                                                                                            |
| [Openverse](https://docs.openverse.org/terms_of_service.html)                  | **kept, last resort** | "You must not scrape the content in the Openverse catalog"; without a key 10 searches a day                                                                                                                                                          |
| [Jamendo](https://devportal.jamendo.com)                                       | optional              | needs a key; "Applications must not be specifically designed to cache the content"                                                                                                                                                                   |
| [Free Music Archive](https://freemusicarchive.org/Terms_of_Use)                | no                    | "You will not attack the Site with automated requests"; its API is gone. Its free songs come through Commons and Open Audio                                                                                                                          |
| ccMixter / dig.ccMixter                                                        | no                    | robots.txt closes `/api/` and `/search`; mostly remixes                                                                                                                                                                                              |
| [Freesound](https://freesound.org/help/tos_api/)                               | no                    | key needed, commercial use to be negotiated; effects, hardly songs                                                                                                                                                                                   |
| Pixabay Music                                                                  | no                    | no music API; "Bulk, large-scale or systematic copying of Content is strictly prohibited"                                                                                                                                                            |
| Mixkit                                                                         | no                    | forbids to "use scripts or bots to mass download Items"                                                                                                                                                                                              |
| NCS                                                                            | no                    | forbids "downloading in bulk or by automated means, scraping, using bots"                                                                                                                                                                            |
| YouTube Audio Library                                                          | no                    | only inside YouTube Studio, no API                                                                                                                                                                                                                   |
| Tribe of Noise                                                                 | no                    | forbids robots; much is share-alike                                                                                                                                                                                                                  |
| StreamBeats, Bandcamp                                                          | no                    | downloads through Bandcamp, "personal, non-commercial use"                                                                                                                                                                                           |
| Uppbeat                                                                        | no                    | account needed, 3 free downloads a month                                                                                                                                                                                                             |
| Bensound                                                                       | no                    | licence per download, can be withdrawn                                                                                                                                                                                                               |
| Musopen                                                                        | no                    | about 5 free downloads a day with an account; refuses programs (403)                                                                                                                                                                                 |
| Free-Stock-Music                                                               | no                    | robots.txt closes the download address                                                                                                                                                                                                               |
| Chosic, OpenGameArt, Audionautix, filmmusic.io                                 | no                    | refuse programs (403 or a bot check); not worked around                                                                                                                                                                                              |
| FreePD                                                                         | no                    | closed in 2025                                                                                                                                                                                                                                       |
| Free To Use, Dogmazic, TeknoAxe, Josh Woodward's site                          | no                    | no documented way for an app; some of Woodward's songs are on Open Audio                                                                                                                                                                             |
| hearthis.at, Mirlo                                                             | no                    | third-party key; nearly all songs keep all rights                                                                                                                                                                                                    |
| Meta Sound Collection, Instagram's own library                                 | no                    | only for people logged in, only in Meta's apps                                                                                                                                                                                                       |
| Indian research sets (Saraga, Sanidha, Kaggle)                                 | no                    | non-commercial or share-alike; separate tracks for study, not songs                                                                                                                                                                                  |
| [Abhishek Chaudhary](https://abhishekchaudhary.com/license), own site          | **added, by search**  | eight Hindi and Urdu songs he wrote and sings, CC BY 4.0, "Instagram Reels" named. The same recordings "sit inside Content ID", so the app never chooses them and the list says so. His "reimagined" songs are generated: never                      |
| Antti Luode, on Commons                                                        | **added**             | about 1,800 instrumentals, CC BY 3.0; only the two dozen whose titles name an Indian instrument or place                                                                                                                                             |
| [CreatorChords](https://creatorchords.com/licensing-info/)                     | no                    | CC BY 4.0, but videos on Facebook and Instagram are claimed when the credit is missing; cinematic, nothing Indian                                                                                                                                    |
| [Silverman Sound](https://www.silvermansound.com)                              | no                    | CC BY 4.0, but forbids "scraping or bulk-downloading the catalogue with automated tools"                                                                                                                                                             |
| [Fesliyan Studios](https://www.fesliyanstudios.com/policy)                     | no                    | free only for videos that earn nothing                                                                                                                                                                                                               |
| Purple Planet                                                                  | no                    | sold through a licensing platform; no free licence an app could read                                                                                                                                                                                 |
| StockTune, ElevenLabs music                                                    | no                    | StockTune refuses programs (403); ElevenLabs is generated music                                                                                                                                                                                      |
| PeerTube servers                                                               | no                    | searched for bhangra, dhol and Punjabi music under CC BY: none                                                                                                                                                                                       |
| Zenodo, MTG-Jamendo, the FMA research set                                      | no                    | measurements or copies for research, "non-commercial research and academic use"                                                                                                                                                                      |
| Indian public archives (IGNCA, NCAA, Prasar Bharati, Sangeet Natak Akademi)    | no                    | no open licence found, or non-commercial; IGNCA's site refuses programs                                                                                                                                                                              |
| Indian film songs before 1966                                                  | no                    | the recording is free in India, the tune and words are protected until 60 years after their authors died                                                                                                                                             |
| YouTube, Spotify, Instagram, TikTok, SoundCloud                                | never                 | taking songs from there is copying without permission                                                                                                                                                                                                |

**Chart songs cannot be fetched legally by any app of this kind.** The way that works: cut the reel
to the song's beat, export without it, and pick the song inside Instagram, whose licence covers it.

**Indian music:** about 110 songs: NCERT's ragas, Rabindra Sangeet, dhol, veena, some Tamil pop, sitar and
tabla over a beat (Antti Luode), eight Hindi songs with a voice, two bhangra pieces. No free catalogue
has Bollywood or Punjabi chart music, and none has more than a handful of festive dance songs.

**A free key.** Jamendo (devportal.jamendo.com → new application → client id →
`REELFORGE_JAMENDO_CLIENT_ID`) searches a very large pop, electronic and world catalogue when
somebody asks for a song. Its terms allow free use of the API "for non-commercial uses" and no stock
kept in advance, and only its CC BY and CC0 songs would be used.

Hardening: sources only fetch `https` URLs to public host names (no IP literals, no
`localhost`/`.local`), downloads must answer `audio/*`, are capped at 80 MiB and 5 minutes, and
a 429/503 cools the source down for `Retry-After`. Searches fall back to the stale cache and
to already-downloaded tracks when offline; the UI shows a warning, never an exception.

A download that breaks off goes on from where it stopped (up to four times, `Range` with the file's
version), so a lost connection does not cost the song; half a file is never kept as a song. A server
that sends nothing at all is left alone for a while and another song is taken.

A source's cooldown is kept on disk, so restarting the server does not ask again early. The
host's own lists answer first, in well under a second. A catalogue across the network is asked only
when they have fewer than six songs, and gets 1.5 s when there is at least one to show.

Whose song it is: an Audius upload whose title credits somebody else ("Song - Singer", "(Singer
Version)", "(From Film)") is left out together with everything by that uploader, as are remixes,
covers, loops and music labelled as generated. One artist does not fill the top of a list
(`spreadArtists`). A search for an Indian language or festival also looks for raga, sitar, dhol and
similar tags (`related` in `types.ts`); occasions ("wedding", "gym") look for the styles that fit.

### Songs kept ready

The host fills shelves (`shelves.ts`): what a reel should feel like (happy, party, energetic, fast,
slow, chill, sad, romantic, cinematic, inspiring, dark, funny) and what the music is (lo-fi, hip hop,
trap, synth, pop, funk, jazz, rock, acoustic, latin, Indian, piano, games), 8 to 40 songs each. Every shelf gets 5 songs first (Indian 10); the rest follows at 10 songs a
day, and full shelves then take in new songs in place of old ones. A run every 20 minutes fetches up to
10, one at a time, only while the host has no other work and is on mains power (`power.ts`). Nobody listens first, so every
song is measured on arrival (`quality.ts`, `inspect`): songs that are cut short, mostly silent, too
quiet or missing one side are thrown away and never offered again (`refused.json`). Tempo, energy, how
clear the beat is (`beat`) and how far the best part stands out (`lift`) decide whether a song counts
for a shelf and how it is ranked.

After the first songs, each day begins with the newest song each of pop, soft, lo-fi, dance and hip hop,
and Indian (`DAILY`): one by an artist a day, two a week, none rather than one that does not fit. What
comes in by itself is instrumental, English or in an Indian language as far as title and tags say so, and
not marked explicit; everything else is found by searching.

How much new free music there is (counted 27 December 2026): of 12,506 songs of the last 60 days on
Audius, 37 are CC BY and 16, by 9 artists, pass every check, about one every four days. The netlabels had
none that was usable, Commons reissues, Scott Buckley one a month. Five really new songs a day do not
exist in the sources above.

A song the host does not have plays all the same: a 450 kB piece from its middle becomes a 10 s
sample (`samples/`, the last 200), and the whole song is fetched and analysed meanwhile, so adding it
is quick too. Measured on 25 December 2026, 5 or 6 random songs of each source: 1.6 s (Scott Buckley),
2.1 s (Commons, Open Audio), 3.0 s (Audius), 3.1 s (Incompetech), 4.7 to 6.1 s (Internet Archive) until
it plays; the whole song takes 2 to 80 s.

What filling costs, measured on 26 December 2026 on an empty host (20-thread laptop with other work
running, everything started for it counted, 60 of the 69 songs read from the disk instead of the
network): the first set is 69 songs and takes 64 minutes of processor time: 47 for the download, the
checks and the exact beats (41 s for each song) and 17 for the light versions (15 s each). After that
10 songs a day are some 9 minutes a day. The beat model runs on one thread without busy waiting (5 s of processor time
for 30 s of music instead of 11), and not for songs over 6 minutes. A run stops within 0.1 to 4 s when
a job starts.

The light version is made ahead because of slow lines. Measured at 2 Mbit/s with three songs of 7.5 to
13.6 MB, from the tap on Add to the first sound: 1.8 to 4.8 s with it. Without it the
song plays in pieces of ten seconds cut by the host: 4.4 to 9.2 s (five songs of 5 to 14 minutes) and
0.25 to 0.37 MB loaded. Before, the phone loaded the whole original meanwhile (4 to 13 MB), and one song
in three did not start within two minutes.

Cache (`<data>/music`): `catalogues/` (the lists), `search/` (Openverse and Jamendo answers),
`refused.json`, `tracks/<source>-<hash>/` with the original audio, a light version, `meta.json` (with
what was heard), `analysis.json` (BPM, beats, bars, loudness envelope) and `preview.m4a`. Budget 8 GiB
(`REELFORGE_MUSIC_CACHE`), least-recently-used songs are removed first; a song in a reel is a copy of
its own and stays.

## 2. Analysis and chorus detection

One FFmpeg decode feeds the existing beat tracker (`analyzeBeats`, now with a `tap` hook) and a
10 Hz loudness envelope. `sections.ts` normalises the envelope (10th-95th percentile), smooths
it over 1 s and scores every bar start by mean energy over the reel length, the energy of the
first 8 s (the hook has to land immediately) and the energy rise into it (a chorus enters with
a jump). Where the bass (below 150 Hz) is counts for half, so a build-up as loud as the drop
does not win over it, and the start is the bar line itself. Earliest best wins ties. Tested on synthetic songs (intro / chorus / verse / outro).

The DSP tracker (`analyzeBeats`) answers first. Where the Beat This! model is installed, `refine`
replaces the beats and bars of songs on the host with the model's: up to 24 per daily run, one at
a time (3 to 6 s on several cores each), only while the host has no job to do.
A preview needs the loudness only, so it does not wait for the beats.

Phrases: `phraseStarts` groups the bars into 4-bar phrases, phase chosen where the per-beat
loudness rises most (core `musicGrids`); a phrase start gets a small bonus, so the bed enters
where a chorus or drop actually begins. The import's section is chosen for the reel's length
(`length`), and core `pickMusicSection` does the same on the client from waveform energy.

Quick reels (under 1.3 s a picture, the energetic styles, or asked for as handmade) send
`build: true` and get a part that opens up in the middle (`findBuild`): on a bar at 40 to 60 % of
the reel, else 30 to 65 %, the music gets at least 3 dB louder and fuller and stays so. That bar is
`section.rise`. A song without such a place gets none and keeps the rule above; about half of the
songs have one. It decides only between songs that go with the pictures as well. The part starts
on a bar whose first beat is heard, if it can where the band of the voice has a gap; otherwise
`section.soft` makes the music come up over 80 ms, for a word may run across the start.

## 3. Music options and the edit (core `ops/music.ts`, `ops/musicgrid.ts`)

| Op                                               | What it does                                                                                                                                                                                                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `insertMusicClip`                                | the bed at 0, replacing any other bed (a bed on a locked track is an error, never a second bed); 30 ms de-click fade-in when it enters on a beat (the drop still hits), 300 ms off the grid; fade-out from the last bar line 0.6–2.5 s before the end |
| `swapMusic`                                      | new song, same edit: replaces the bed, keeps volume / ducking, `retimeToBeats` moves every cut to the nearest new beat (extending shots when the footage allows, so the reel keeps its length)                                                        |
| `startMusicFrom`                                 | `drop` (best section) / `start` / µs; markers and fades follow                                                                                                                                                                                        |
| `setMusicMix`                                    | music volume, original-sound balance, ducking                                                                                                                                                                                                         |
| `applyMusicSetting`                              | the chat's music options (`music_louder`, `music_duck`, `music_from_drop`, `music_remove`, `original_off`, …)                                                                                                                                         |
| `musicGrids`, `pickMusicSection`, `musicEndFade` | beat / bar / phrase grids, best section for a length, bar-line fade-out                                                                                                                                                                               |

Auto edit takes a music mood independent of the visual style, volume, beat sync on/off and
"song starts at the drop / from the beginning", returns up to 5 `musicChoices`, and "Swap song"
re-plans the edit on another choice's beats in place of the Auto edit step.

Mix: hard clip edges get a 6 ms de-click fade (compile `DECLICK`); loudness is normalised
two-pass (`loudnorm` measured, then linear) to the export target (−14 LUFS, true peak −1.5
dBTP). `test/render/music.e2e.test.ts` renders a reel and measures it.

## Trending sounds (trend-matched, never generated, never embedded)

Owner rule: **no AI-generated music anywhere**; music follows what is trending today.

- **Trend-matched ordering (default).** `MusicSuggestRequest.order` defaults to `trend`:
  the trend engine (`src/trends`) hands the library today's top chart sounds as profiles
  (`TrendSoundProfile`: BPM — measured by Deezer or estimated from the genre — and genre,
  mood and energy derived from genre/tempo in `trends/sounds.ts`). `rank.ts` scores every
  royalty-free candidate as 0.55 × the reel-fit score + 0.45 × similarity to the closest
  trending sound (tempo 0.5, genre/mood words 0.25, energy 0.25, scaled by chart rank) and
  records `trendMatch` ("sounds like …"). Auto music, Auto Edit and "Find similar free
  track" (`sound`: one specific chart sound) all use it; `order: 'relevance'` turns it off.
- **What goes with the pictures comes first** (`songWish` in `packages/core/src/reel/song.ts`). When
  nobody named a song or a mood, the reel asks for styles: a wedding for love songs and acoustic, a
  city at night for phonk, R&B and synthwave, an Indian celebration (known by henna, saris, lamps,
  never by faces) for dhol and sitar. Each request also says what does not fit (techno on a hike,
  8-bit, comedy and carols anywhere). A chosen style keeps its own sound; the pictures narrow it.
  In `rank.ts` the fit counts up to 0.35, a wrong style -0.6, a recording from before 2016 -0.2,
  a new one up to +0.2 (less each year, nothing after five, and only when it fits),
  the last reel's song -0.5 (fading over 12 reels), its artist and kind up to -0.2, and the chart
  similarity 0.15 instead of 0.45.
  The shelves `seaside`, `evening`, `heartfelt`, `outdoors`, `feast` and `festive` keep songs for it.
- **"Trending sounds today"** (Audio panel and Export dialog): name, artist, BPM (est.),
  source and freshness (first-seen tracking in the trend state); **Add this sound when you
  post** copies the name for Instagram's sound picker; **Find similar free track** inserts
  the trend-matched royalty-free pick with core `insertMusicClip`; **Match cuts to this
  sound** re-times the main-track cuts to the sound's grid (bars when the downbeats are
  clear).
- **Downloads** lists full recordings stored by the host via authenticated GET `/api/music/available`. GET `/api/music/tracks/:id/download` streams a known library recording as an attachment without creating a project asset. Artist credits remain available in the library. The cache can evict older tracks under pressure.
- **Include music** defaults to on unless the creator explicitly chose Instagram cuts. Copying or previewing does not mute the export. Adding new music clears that posting choice. A chosen new-reel soundtrack starts at timeline zero and is trimmed to the requested length.
- **Auto Edit** shows the suggested trending sound with Copy in its result.

### "Preview with my reel" and the providers' terms (checked 27 Nov 2026)

The owner asked to play a trending sound's official 30 s preview in sync with the edit. The
terms were reviewed before shipping it:

- **Apple (iTunes Search API, performance-partners.apple.com/search-api):** previews are
  promotional content only and must be "streamed only, and not downloaded, saved, cached, or
  synchronized with video" and "not used for independent entertainment value". Playing a
  preview in sync with a reel is exactly what is excluded, so **Apple previews are not used
  at all**.
- **Deezer (developers.deezer.com/termsofuse, last updated 27 Oct 2026, and /guidelines):**
  the API exposes 30 s extracts, but access is for "Developers who have been expressly
  selected and approved by DEEZER", for private non-commercial use; local copies are not
  allowed (III.4), "The Developer shall not combine any Content with visual or audiovisual
  images" (III.2), and the content may not be modified (III.10).

Playing a Deezer preview over the reel is therefore **not covered by default**. ReelForge
ships it **off**: the row offers **Listen on Deezer** (opens the sound's Deezer page) and
**Match cuts** uses the chart BPM grid; no preview audio is requested at all. A host owner
who has Deezer's approval can enable it with `TRENDS_SOUND_PREVIEW=1`: the preview is then
streamed through the host (`GET /api/trends/sounds/preview`, CDN allow-list `*.dzcdn.net`,
`cache-control: no-store`), decoded in memory and played by the preview engine's audio graph,
looped every 30 s in place of the music bed — never written to disk, never an asset, never in
an export — and "Match cuts" analyses the stream with the beat tracker (Beat This!, else
DSP). Sounds without a preview say so and offer the closest free match.

## 4. AI music generation: evaluated, not adopted

Candidates (late 2026) and why none is the default:

| Model                              | Weights licence           | Verdict on this laptop                                                                                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ACE-Step 1.5 (GGUF, `acestep.cpp`) | MIT                       | Needs a C++ build or a temporary third-party Windows binary host (no signed release, no pinned sha256 from the project); the turbo DiT is 1.4-2.5 GB plus a 0.6-4 B LM, a VAE and a text encoder (up to ~7.7 GB). No published numbers for a 780M, and with 16 GB shared RAM it cannot run next to the editor and an export. |
| HeartMuLa 3B                       | Apache-2.0                | 3 B autoregressive codec LM: far from real time on CPU/iGPU.                                                                                                                                                                                                                                                                 |
| Magenta RealTime 2 (ONNX)          | CC BY 4.0 (attribution)   | Streaming model; ONNX export is community-made and the host loop is JS/WebGPU only, no Node reference.                                                                                                                                                                                                                       |
| MiniMax Music 3                    | open weights, ~11 B       | Too large.                                                                                                                                                                                                                                                                                                                   |
| YuE, MusicGen                      | non-commercial / CC BY-NC | Cannot be a default.                                                                                                                                                                                                                                                                                                         |

The bar was 30 s of audio in under ~2 minutes with decent quality without starving the rest
of the host. ACE-Step 1.5 is the only plausible one; its distribution story (no pinned,
verifiable Windows build) and footprint do not meet our bootstrap rules yet, so there is no
`music.generate` job. The adapter seam is ready: add a `MusicSource` whose `search` returns a
generated track (`source: 'generated'`, licence `generated`) once a verifiable build exists.

## Measurements (ThinkPad T15, Ryzen 7 PRO 8840U, live Openverse)

See `apps/server/test/music/live.test.ts` (`RF_MUSIC_LIVE=1`) for the harness. Numbers from
the last run are in the PR description / result JSON.

## Configuration

| Variable                      | Default | Meaning                            |
| ----------------------------- | ------- | ---------------------------------- |
| `REELFORGE_MUSIC_ONLINE`      | on      | search the online catalogues       |
| `REELFORGE_MUSIC_CACHE`       | 8gb     | disk space for songs kept ready    |
| `REELFORGE_JAMENDO_CLIENT_ID` | unset   | enables the Jamendo source         |
| `TRENDS_SOUND_PREVIEW`        | off     | synced Deezer previews (see above) |

## API

| Method | Path                                                        | Notes                                                                                                                                                                       |
| ------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/music/sources`                                        | sources and availability                                                                                                                                                    |
| GET    | `/api/music/search?q&mood&genre&bpmMin&bpmMax&source&limit` | metadata only                                                                                                                                                               |
| POST   | `/api/music/suggest`                                        | `{vibe?, mood?, genre?, targetBpm?, energy?, order?, sound?, duration, hasSpeech, limit, analyze, projectId?}` → ranked tracks with `trendMatch` (runs job `music.suggest`) |
| POST   | `/api/music/import`                                         | `{trackId, length?, build?}` → `{asset, bpm, beats, downbeats, section}`                                                                                                    |
| GET    | `/api/music/tracks/:id`                                     | one track                                                                                                                                                                   |
| GET    | `/api/music/tracks/:id/preview`                             | 10 s AAC from the chorus, Range supported                                                                                                                                   |

From server code (e.g. the Auto Edit flow): `suggestMusic(ctx, request)` and
`importMusic(ctx, trackId, { length })` in `apps/server/src/music/index.ts`, then core
`insertMusicClip(project, { asset, sourceStart, length, duck, beats, downbeats })`.
| GET | `/api/trends/sounds/preview-info?title&artist` | `{available, source?, duration?}`, or `{available: false, disabled: true}` when off |
| GET | `/api/trends/sounds/preview?title&artist` | Deezer 30 s preview streamed through (opt-in, no-store) |
| POST | `/api/trends/sounds/beats` | `{title, artist?, bpm?}` → beat/bar grid of the preview, else a BPM grid |
