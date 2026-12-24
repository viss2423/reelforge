# Local AI jobs

All AI runs on the host (CPU / iGPU). `index.ts` exports `aiJobs`, which the job queue
registers.

| kind       | resource | result                                   | cached on asset      |
| ---------- | -------- | ---------------------------------------- | -------------------- |
| transcribe | ai       | `{ words, language, model, backend, … }` | `transcript`         |
| silence    | cpu      | `{ ranges, thresholdDb, … }`             | no                   |
| beats      | cpu      | `{ bpm, beats, downbeats, engine }`      | `beats`, `downbeats` |
| scenes     | cpu      | `{ scenes, engine, fallback? }`          | `scenes`             |
| film       | cpu      | `{ parts }`                              | `film`               |
| denoise    | cpu      | `{ model, cached, seconds, speed }`      | `cleanVoice`         |
| reframe    | ai       | `{ path, subjects, mode, … }`            | no                   |
| matte      | ai       | `{ model, provider, frames, fps… }`      | `matte`              |
| highlights | ai       | `{ variants[{ moments[] }], ranker }`    | no                   |
| copywriter | ai       | `{ hooks, caption, hashtags }`           | no                   |
| emphasis   | ai       | `{ marks, chapters }`                    | no                   |

The last three are the local language model (see [llm/README.md](llm/README.md)).

Tools and models come from `pnpm bootstrap` (`scripts/setup.mjs`) and live in the data dir
(`REELFORGE_DATA`, default `~/.reelforge`): `bin/whisper/whisper-cli(.exe)`,
`models/whisper/ggml-*.bin`, `models/face/yunet.onnx`, `models/rnnoise/*.rnnn`,
`models/beats/*` (Beat This! + mel filterbank), `models/objects/dfine_s_coco.onnx`,
`models/saliency/u2netp.onnx`, `models/shots/transnetv2.onnx`,
`models/denoise/deepfilternet3/*`, `models/asr/parakeet-tdt-0.6b-v3-int8/*` (see `scripts/lib/ai-models.ts`), `models/matte/modnet.onnx`, `models/matte/birefnet-512.onnx`.
The `matte` job (AI background removal, text behind subject) is documented, with its
benchmark, in [matte/README.md](matte/README.md).

**Where each model runs** is reported per host in Settings → Diagnostics → Host profile
(`src/host.ts`). DirectML (MODNet, TransNetV2) is vendor-neutral DirectX 12 and uses the
default adapter (onnxruntime's `deviceId` 0, the first DXGI adapter): on an AMD-only laptop
that is the Radeon iGPU. On the RTX 4070 + Iris Xe dev host adapter 0 was measured to be
the fast one (MODNet 512², Dec 2026, CPU busy with other work: default/`deviceId` 0 41–45
ms per frame, `deviceId` 1 316 ms, CPU 1390 ms), so no adapter override is needed there.

## Backend choices and benchmarks

Measured on the reference host: ThinkPad T15, Ryzen 7 PRO 8840U (8C/16T), Radeon 780M,
16 GB, Windows 11, FFmpeg 9.0.2 (Gyan full build), whisper.cpp v1.9.5,
onnxruntime-node 1.31. RTF = processing time / media duration (lower is faster).

### Transcription

Speech is a 59 s SAPI TTS sample whose ground-truth word onsets are known.

| backend                                                     | wall time | RTF   | onset MAE |
| ----------------------------------------------------------- | --------- | ----- | --------- |
| whisper-cli, `base`, DTW timing (CPU)                       | 12 s      | 0.20  | 39–46 ms  |
| whisper-cli, `large-v3-turbo-q5_0`, DTW timing (CPU)        | 144 s     | 2.44  | —         |
| FFmpeg `whisper` filter, `large-v3-turbo-q5_0`, Vulkan iGPU | 14 s      | 0.24  | no words  |
| FFmpeg `whisper` filter, `large-v3-turbo-q5_0`, CPU         | 25 s      | 0.42  | no words  |
| **hybrid** (default): FFmpeg GPU turbo text + cli base DTW  | 20 s      | 0.335 | 46 ms     |

- **whisper.cpp build**: upstream publishes no Windows Vulkan binary, and building one is
  out of scope for the bootstrap, so Windows x64 installs the plain CPU build (AVX2/AVX-512
  ggml kernels with runtime CPU dispatch). It beat the OpenBLAS build because whisper's
  decoder runs small-batch matmuls where BLAS dispatch overhead dominates. A Vulkan or CUDA
  asset is chosen automatically when available (`scripts/lib/whisper.ts`).
- **FFmpeg 9's `whisper` filter** links whisper.cpp with Vulkan offload, so the large model
  runs about 10× faster than whisper-cli on the CPU. It only emits segment text, though, not
  per-token timestamps or probabilities, so on its own it cannot give word timing.
- **Hybrid (default when the filter is present)** runs both at once: large-v3-turbo on the
  iGPU through FFmpeg for the text, and `base` in whisper-cli on the CPU with DTW for word
  timing. `align.ts` aligns the two transcripts with a semi-global edit-distance DP per text
  segment, run over a monotonic window so the cost stays linear in transcript length. Words
  only the large model heard get timings interpolated by character length, with lower
  confidence; agreement between the two models is the confidence signal. `refine.ts` then
  snaps word starts to onsets in the 10 ms level envelope measured during the single decode
  (start MAE drops from 220 ms with raw DTW to about 45 ms), and drops hallucinated words
  that fall in silence. The result has large-model accuracy at roughly base-model speed.
- `backend: 'cli'` (or requesting the small model directly) runs a single whisper-cli pass.
- On short clips (≈10 s) the RTF rises to 0.5–0.9 because model load dominates.

**dGPU host** (i9-13900H, RTX 4070 Laptop 8 GB, whisper.cpp v1.9.6 CUDA 12.4 build, FFmpeg
9.0 Gyan full build; English SAPI speech, 67 s and 102 s; two runs each, ranges are run to
run; a background job kept ~2 cores busy; WER mostly number formatting). Onset MAE is
deterministic per backend:

| backend (`transcribe` job)                   | 67 s: wall / RTF    | 102 s: wall / RTF       | onset MAE (15 / 67 / 102 s) | WER 67 / 102 s |
| -------------------------------------------- | ------------------- | ----------------------- | --------------------------- | -------------- |
| **parakeet** (auto, CPU)                     | 25–28 s / 0.36–0.40 | 23–30 s / 0.22–0.29     | 67 / 69 / 70 ms             | 7.9 / 5.5 %    |
| parakeet before the `leading-silence` fix    |                     |                         | 88 / — / 89 ms              |                |
| hybrid (GPU turbo text + CUDA `base` DTW)    | 14–17 s / 0.21–0.24 | 8.5–24 s / 0.08–0.23 \* | 71 / 69 / 67 ms             | 8.6 / 4.6 %    |
| whisper-cli `base`, DTW, CUDA                | 11 s / 0.16         | 9–18 s / 0.09–0.17      | 71 / 92 / 75 ms             | 7.2 / 5.1 %    |
| whisper-cli `large-v3-turbo-q5_0`, DTW, CUDA | 12–15 s / 0.17–0.22 | 11–15 s / 0.11–0.14     | 84 / 69 / 66 ms             | 7.2 / 4.6 %    |

\* one outlier run of 23.9 s; the other three took 8.5–12.3 s. The first Parakeet run of a process
adds ~17 s of session creation (cached afterwards, `POST /api/ai/warm`).

With CUDA, whisper is 1.5–2.5× faster than Parakeet on the CPU, but once Parakeet's starts
are refined correctly (below) its timing is as good (67–70 ms against 66–71 ms), and its WER
is within a point. Routing therefore stays as it is: Parakeet keeps the GPU free for the LLM,
while whisper on the GPU needs it exclusively (`ai/gpu.ts` unloads the LLM, ~5 GB of VRAM
for the 9B, which then has to load again for the next assistant request).

### Parakeet-TDT (default for European languages, CPU)

`transcribe/parakeet.ts` runs NVIDIA Parakeet-TDT-0.6B-v3 (int8 ONNX, CC-BY-4.0, credited in
Settings → Diagnostics and MODELS.md) in onnxruntime on the CPU: one pass gives text,
punctuation and word timings (token frame + predicted duration, 80 ms frames), so there is
no second timing model, and the iGPU stays free — the LLM can load or run at the same time
(the whisper GPU path holds the iGPU alone, ai/gpu.ts). Audio is cut into ≤ 75 s windows at
the quietest 20 ms near each limit.

Its word starts are acoustic (the frame a word's first token is emitted at) and nearly
unbiased raw (mean +8…+17 ms on SAPI speech), unlike whisper's DTW starts, which are only
the previous word's end. `refine.ts` therefore only skips leading silence for Parakeet
(`onset: 'leading-silence'`): searching for the last pause inside the word, as for whisper,
mistook frication and stop closures for pauses and moved "fox", "sold", "optimized" 290–660 ms
later (onset MAE 88–89 ms → 67–70 ms, see the dGPU table above).

Routing (`wantsParakeet`): used when installed and the language is one of its 25 (bg, hr,
cs, da, nl, en, et, fi, fr, de, el, hu, it, lv, lt, mt, pl, pt, ro, sk, sl, es, sv, ru, uk)
or `auto`, and no whisper model/backend was requested. With `auto`, the transcript is
judged (`lang.ts`): fewer than 20 words per minute (Chinese and Hindi speech come out as
0–2 words), or ≥ 8 words with mean confidence < 0.55 or no known function words → it is
redone with whisper (`fallback: 'unsupported-language'`). The language is guessed from
function words for filler marking.

Measured on the reference host **while it was heavily loaded by other builds** (CPU 55–99 %
busy; the whisper hybrid ran at RTF 1.0 instead of its usual 0.335), so treat the times as
relative:

| clip                                   | backend  | wall                                       | WER   | onset error                 |
| -------------------------------------- | -------- | ------------------------------------------ | ----- | --------------------------- |
| SAPI English, 2.4 min (3× eval set)    | parakeet | 130 s                                      | 7.9 % | ±50 ms (raw, before refine) |
| same                                   | hybrid   | 279 s                                      | 4.8 % | 48 ms                       |
| German spoken-Wikipedia reading, 2 min | parakeet | 158 s                                      | —     | —                           |
| Hindi speech / Chinese article (auto)  | parakeet | 59 / 42 s → 2 / 0 words → whisper fallback |       |                             |

- WER difference is mostly number formatting ("100%", "40" vs the spoken words in the
  reference) — arguably better for captions.
- The 650 MB int8 encoder takes 25–80 s to create a session on the loaded host; sessions
  stay cached for 10 minutes and `POST /api/ai/warm` (AI panel opened) preloads them.
  Unloaded, the encoder ran 2.7–3.5 s per 7.5 s of audio and the decoder 7–13 ms per step,
  both far from published CPU numbers (~30× realtime) — re-measure on a quiet host.
- `backend: 'hybrid' | 'cli'` or a whisper `model` in the payload still forces whisper.

### Other jobs

| job                  | measurement                                                    |
| -------------------- | -------------------------------------------------------------- |
| beats (DSP fallback) | 3-min 44.1 kHz track: 0.8-1.1 s end-to-end                     |
| reframe              | 37.6 analysed frames/s at 5 fps × 320 px (≈7.5× realtime), CPU |
| FFT                  | 2048-point real FFT ≈ 0.1 ms                                   |

- **beats**: FFmpeg decodes to 22.05 kHz mono float32 over a pipe. The chunks go straight
  to a worker thread (STFT with Hann window and hop 512, log spectral flux, autocorrelation
  tempo with a log-Gaussian prior at 120 BPM, Ellis DP beat tracking, downbeat phase), so
  decoding and DSP overlap and the event loop is never blocked.
- **reframe / YuNet execution provider**: YuNet is tiny (~75 k parameters). CPU takes
  2.1 ms per 320×180 frame (4.6 ms at 320×568). DirectML takes 4.3 ms and 28.8 ms, because
  upload and dispatch cost more than the GPU saves, and its session starts in 380 ms against
  140 ms for CPU. `auto` therefore selects CPU, and `provider: 'dml'` stays available for
  weak CPUs. Frames stream as raw video from FFmpeg (D3D11VA decode with a portable
  fallback, rotation honoured) with backpressure, so memory stays flat on long videos.
- **scenes** (fallback engine): `scdet` on a 320 px hardware-decoded downscale, with cuts closer than 250 ms
  merged.
- **silence**: the threshold is max(-50 dB, speech level − 25 dB). The speech level is
  the 80th percentile of gated 10 ms RMS levels from the same decode, and ranges are padded by
  100 ms on each side. Under steady noise (a fan, hiss) the threshold sits just above the noise
  floor, only steady stretches count, and 250 ms is kept after speech (soft last consonants).

## Shot boundaries (`scenes`): TransNetV2

**Default engine: TransNetV2** (Souček & Lokoč 2020; MIT), `shots/transnet.ts`, with FFmpeg
`scdet` as the fallback when the model is missing or fails (`engine: 'scdet'` forces it). The
cached `scenes` feed Auto edit and highlights (visual segments are cut at shot starts),
reframe (the camera cuts instead of panning) and "Split at scenes", so all of them now cut on
real shot changes, including dissolves and fades.

- **Input**: 48×27 RGB frames from the editing proxy (640 px, much cheaper to decode than the
  original) at the source rate up to 30 fps (60 fps → 30). 100-frame windows, step 50, the
  middle 50 predictions kept, 25 copies of the first / last frame as padding (the reference
  `predict_frames`). Decode overlaps inference (one window in flight).
- **Post-processing**: the reference uses only the cut head (> 0.5). We also use the
  transition head: a frame belongs to a transition if either head is > 0.5, runs closer than 8
  frames merge (a fade through black is one transition), a run counts if the cut head fired or
  the transition head held ≥ 2 frames, and the new shot starts on the first frame after the run.
  This catches dissolves whose cut-head peak is below 0.5.
- **Provider**: DirectML by default on Windows, under a _shared_ iGPU lease (`ai/gpu.ts`): it
  overlaps LLM requests (31 MB of weights, nothing to unload) but waits for exclusive jobs
  (matting, whisper on the GPU). CPU elsewhere, or with `REELFORGE_SHOTS_PROVIDER=cpu` /
  payload `provider: 'cpu'`. A DirectML load failure falls back to the CPU.

Benchmark (`bench/shots.ts`). Synthetic reel, 40 s at 25 fps with exact ground truth: 12
shots built from Sintel / Tears of Steel stills with Ken Burns moves plus two real single-shot
takes; 5 hard cuts, 3 dissolves, 2 fades through black, 1 wipe; distractors that are _not_
cuts: a 2-frame camera flash, a whip pan and a strobe. Match tolerance ±2 frames (gradual
transitions: anywhere inside the transition ±2 frames). Host heavily loaded by other builds
(CPU 90 %+, a vite build running), so the times are pessimistic:

| engine         | precision | recall | F1   | missed                           | false cuts                    | speed (decode + inference) |
| -------------- | --------- | ------ | ---- | -------------------------------- | ----------------------------- | -------------------------- |
| scdet          | 0.47      | 0.54   | 0.50 | 3 dissolves/fades, 1 wipe, 1 cut | 8 (flash, every strobe flash) | 3 s (≈ 340 frames/s)       |
| TransNetV2 CPU | 1.00      | 0.92   | 0.96 | the wipe                         | 0                             | 11–18 frames/s             |
| TransNetV2 DML | 1.00      | 0.92   | 0.96 | the wipe                         | 0                             | 24–62 frames/s             |

Real footage: Tears of Steel (60 s, hard cuts only): both engines give the identical 12 cuts.
Sintel trailer (52 s, many dissolves and fades to titles): scdet finds 6, TransNetV2 18; I
checked every extra one frame by frame: 17 are real transitions scdet missed (dissolves, fades
to/from black, title cards), 1 is a false cut (19.58 s, a figure running through a dark alley).

Speed: inference alone is ≈ 2.4 s per 100-frame window on 4 CPU threads (3D convolutions;
rewriting them as 2D convolutions made no difference) and ≈ 0.3 s on DirectML (160 frames/s),
so a 60 s clip takes ≈ 10–25 s on DirectML and about real time on the CPU. That is slower
than scdet but runs once per asset (cached) and in parallel with transcription in Auto edit.

## Clean voice (`denoise`): DeepFilterNet3

**DeepFilterNet3** (Schröter et al., INTERSPEECH 2023; MIT OR Apache-2.0), the three official
ONNX graphs from the project's release archive (`enc`, `erb_dec`, `df_dec`, 2.2 M parameters,
48 kHz full band). The signal processing around them (Vorbis-window STFT 960/480, ERB and
complex features with exponential normalisation, ERB gains, the 5-tap complex deep filter,
overlap-add, delay compensation) is ported from libDF to TypeScript (`denoise/dfn.ts`, with a
mixed-radix FFT for 960 points in `denoise/fft.ts`). It runs entirely in a worker thread
(`denoise/worker.ts`), so the server stays responsive.

- **Non-destructive**: the job renders `voice-clean.flac` (mono, 48 kHz) next to the original
  and records `asset.cleanVoice`. Clips opt in with `audio.cleanVoice`; the export plays the
  rendering instead of the asset's track (`CompileContext.resolveCleanVoice`) and skips the
  RNNoise denoise on top. Turning the switch off (or undo) restores the original; without a
  ready rendering the original plays. The editor preview still plays the original track (as it
  already does for the RNNoise denoise and voice enhance).
- **Where**: AI → Clean audio → _Clean voice_, the clip's Voice & mix section, and optionally
  inside Quick clean and Auto edit (on when the model is installed; applied to clips with
  speech only; a failed rendering never fails the edit).
- **Accuracy of the port**: compared with the reference pipeline (libdf 0.5.6 Python bindings
  for the DSP + onnxruntime with the same graphs, following `df/enhance.py`): run as one block
  the output matches to 1.6e-6 (111 dB SNR of the difference). Long files run in 30 s blocks
  that re-read 3 s of history (the graphs reset their GRU state on every run): 29–30 dB from the
  single-block result at a 7–10 s block size, and identical at the default 30 s block on a 20 s
  test. `test/ai/denoise.test.ts` checks 48 reference samples.
- **Quality**: 20 s of real speech mixed with pink noise, 120 Hz hum and clatter at 5 dB SNR:
  SI-SDR 5.4 dB → 13.6 dB (identical to the reference).
- **Speed** on the loaded host: DSP 0.06× realtime, the whole job 0.27–0.32× realtime (20 s
  of audio in 5.4–6.4 s); the published 0.017 RTF is for an idle 4-thread CPU.

## Shot tagging (SigLIP2): measured, not shipped

SigLIP2-base (Apache-2.0) zero-shot shot tags were evaluated for Auto edit ranking. On this
host the vision tower costs **505–535 ms per 224 px frame** with the int8 ONNX export (811 ms
fp32) on 4 CPU threads, and 141 ms on DirectML (fp32, batch 8) — about 10× the research
estimate. One frame per shot (or per 3 s of a long take) adds 5–12 s of CPU per minute of
footage, competing with Parakeet ASR, which is already the CPU bottleneck of Auto edit; on
DirectML it would contend with the LLM. It also needs a 94–372 MB download and label
embeddings computed offline with the 283 MB text tower and its Gemma tokenizer. Not worth it
until ASR leaves the CPU free or a smaller tagger (MobileCLIP-class) is evaluated.

## Neural beat tracking (`beats`)

**Default engine: Beat This! small** (Foscarin, Schlüter & Widmer, ISMIR 2024; 2.1 M
parameters, 4.9 MB ONNX; weights and code MIT, JKU Linz), with the DSP tracker (spectral flux
\+ Ellis DP, see above) as the fallback when the model is not installed or `engine: 'dsp'` is
requested. Beat This! needs no DBN post-processing: the network emits per-frame beat and
downbeat logits at 50 fps, we pick peaks (`neural.ts`).

- **Front end** (`mel.ts`, in the beat worker, overlapping decode): 22.05 kHz mono (channels
  averaged with `pan`, not FFmpeg's √2 louder `-ac 1`), STFT 1024/441 centred, magnitude/√1024,
  torchaudio's 128-band mel filterbank, `log1p(1000·x)`. Verified against the reference
  `mel_spectrogram.onnx` (max error 2.2e-5 on log-mel values).
- **Windows**: 30 s (1500 frames) with 6 frames of border and `keep_first` aggregation, exactly
  like the reference `split_piece`; two windows run concurrently.
- **Result** also carries `downbeats` (bar starts) and `engine`; both beats and downbeats are
  cached on the asset. Sync options in the AI panel: cut on the beat, every 2 beats, every bar
  or every 2 bars (`syncToBeats({ unit, every, downbeats })`).
- **Sessions** come from the shared pool (`../onnx.ts`): loaded lazily, released 60 s after the
  last use.

### Candidates and benchmark

Synthetic music with exact ground truth (8 styles x 60 s: four-on-the-floor, swung hip-hop,
174 BPM drum & bass, piano without drums, 3/4 waltz, humanised funk with a tempo ramp
100 → 116, noisy reggaeton, loud off-beat hi-hats; `test/ai/music-synth.ts`), F-measure within
±70 ms (first 5 s ignored, mir_eval convention). Host: ThinkPad T15 (Ryzen 7 PRO 8840U),
onnxruntime-node 1.31, **CPU provider**.

| engine                          | beat F | downbeat F | BPM within 4 % | model size |
| ------------------------------- | ------ | ---------- | -------------- | ---------- |
| DSP (previous default)          | 0.622  | 0.287      | 5/8            | none       |
| Beat This! small0 (**default**) | 0.916  | 0.942      | 6/8            | 4.9 MB     |
| Beat This! final0               | 0.932  | 0.898      | 6/8            | 83–190 MB  |

(The two BPM misses of both neural models are the 3/4 waltz, reported at half tempo although
beat F is 0.5-0.6 there, and the tempo-ramp track, whose mean tempo (108) differs from the
starting tempo (100) the check uses.)

Real music: nine Kevin MacLeod tracks from incompetech.com (CC BY 4.0; BPM from his published
catalogue), 2.5–3.5 minutes each, tempo error within 4 %:

| track (published BPM)             | DSP   | small0 | final0 |
| --------------------------------- | ----- | ------ | ------ |
| Carefree (96)                     | 96.1  | 96.0   | 96.0   |
| Fluffing a Duck (122)             | 61.1  | 121.9  | 122.0  |
| Funkorama (101)                   | 50.6  | 101.0  | 101.0  |
| Investigations (94)               | 94.8  | 95.1   | 94.9   |
| Local Forecast – Elevator (82)    | 109.8 | 82.0   | 82.0   |
| Monkeys Spinning Monkeys (144)    | 143.9 | 273.2  | 144.0  |
| Pixel Peeker Polka – faster (144) | 72.5  | 145.8  | 145.0  |
| Sneaky Snitch (87)                | 87.0  | 87.0   | 87.0   |
| Wallpaper (92)                    | 93.0  | 93.0   | 93.0   |
| **within 4 %**                    | 5/9   | 8/9    | 9/9    |

Speed on this host (FFmpeg decode + log-mel + inference, end to end; the machine was shared
with other builds, so these are conservative): 3-minute tracks take 3.6-7 s with small0 and
7-12 s with final0, against 0.8-1.1 s for DSP when idle. The neural engine is therefore ~5×
slower than DSP but 8× faster than real time and runs once per asset (cached). It is the
default because it fixes the DSP tracker's half/double-tempo and off-beat failures (beat F
0.62 → 0.92) and finds bar starts.

- **Why small0**: final0 is 0.016 better in beat F and more robust on real music (one
  double-tempo slip for small0) but twice as slow and 17-40× larger. `findBeatModel(paths,
name)` accepts another file name in `models/beats/`.
- **DirectML**: 3-4× slower than the CPU provider on this 780M (transformer attention over
  1500 frames dispatches poorly), so the neural beats stay on CPU. The Ryzen AI NPU was not
  evaluated (onnxruntime-node does not bundle the VitisAI provider).
- **Other candidates**: madmom's RNN+DBN needs Python/Cython (not runnable via ONNX without a
  custom DBN); Beat This! `final0` 190 MB static graph is the WebGPU export.

## Smarter auto-reframe (`reframe`)

Two modes, `smart` (default when the models are installed) and `fast` (the original YuNet-only
path, always the fallback):

| stage           | model / method                                                                | license    |
| --------------- | ----------------------------------------------------------------------------- | ---------- |
| people, objects | **D-FINE small** (COCO, 480 px input), onnxruntime CPU                        | Apache-2.0 |
| faces           | YuNet (kept; 8 ms per 640x268 frame)                                          | MIT        |
| no subject      | U²-Netp saliency map → salient region                                         | Apache-2.0 |
| speaker         | mouth-region change minus eye-region change (YuNet landmarks) x speech energy | —          |

`planner.ts` selects the subject: people (large, central, persistent, boosted while speaking),
else a salient COCO object (animals, vehicles, balls), else the saliency centre, else the
centre. Several significant people are all kept in frame by widening the visible area (the
clip scales down to ≥ 50 % at most 1.4x the crop, the blurred background fills the rest); when
they do not fit, the camera follows the active speaker. Shots (cached `scenes`) are planned
independently with hard cuts. The camera is unchanged (dead zone + zero-phase critically damped
spring); `strength` (0 calm ... 1 tight, default 0.5 = the old tuning) scales dead zone, spring
speed and subject-switch hysteresis. The AI panel offers Calm / Balanced / Tight.

### Detector benchmark

Real footage: Tears of Steel (Blender Foundation, CC BY 3.0) 3 min 720p + Sintel trailer
(CC BY 3.0), 116 frames sampled at 0.5 fps. Reference ("pseudo ground truth") for person boxes
is D-FINE small at 640 px, score ≥ 0.5, 148 boxes. "Primary found" is the share of frames whose
largest reference person is detected (IoU > 0.5). Timings: single frame, onnxruntime CPU, 4
threads, host shared with other builds (idle numbers are ~1.5-2x lower).

| detector                   | input | recall | precision | primary found | ms / frame |
| -------------------------- | ----- | ------ | --------- | ------------- | ---------- |
| D-FINE nano, thr 0.3       | 640   | 0.53   | 0.92      | 0.49          | 210        |
| D-FINE nano, thr 0.2       | 640   | 1.45   | 0.70      | 0.80          | 280        |
| **D-FINE small, thr 0.4**  | 480   | 0.93   | 0.82      | **0.92**      | 350        |
| D-FINE small, thr 0.4      | 416   | 0.82   | 0.78      | 0.81          | 294        |
| D-FINE small int8, thr 0.4 | 640   | 0.98   | 0.86      | 0.96          | 4474       |
| DEIMv2 pico                | 640   | —      | —         | —             | 100-600    |
| YuNet (faces only)         | 640   | —      | —         | —             | 8.5        |

Nano misses too many people on cinematic footage; int8 (QDQ) is >10x slower on this CPU; DEIMv2
pico exports with unusable class labels (`class_N`) and unstable timings. D-FINE small at 480 px
is the best trade-off. RT-DETRv4 and DEIMv2-S were considered but not benchmarked (no ready-made COCO ONNX export
with a clear license was found); YOLO-family weights are AGPL and excluded.

End to end on a 60 s clip of Tears of Steel: fast mode 5.7 s
(10x realtime, faces found in 17 % of samples); smart mode 96 s on the shared host (0.6x
realtime at 3 fps; 1.9 analysed frames/s), subject found in 50 % of samples, 15 group-framed
samples, 78 centred (shots without a subject). Smart mode is therefore a deliberate "analyse
once, ~1x realtime" job; use `mode: 'fast'` for a quick pass.

## Visual context in Auto edit

The optional [TinyCLIP ViT-8M/16](https://huggingface.co/onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX)
model (MIT, 24.3 MB int8) runs locally on two CPU threads. Bootstrap verifies the pinned
weights in `models/scene/tinyclip-int8.onnx`. For photos it reuses the subject detector's
RGB frame. For video it samples the poster. Earlier uploads with thumbnails use a
low-priority poster pass. Reusing an asset reuses its scene hint.

The fixed prompts in `sceneHint.ts` use the tokenizer from the same revision.
For silent video, Auto edit can also sample the timeline filmstrip inside selected
shot boundaries (up to 16 frames total across four recordings). The ranker defers
near-duplicates when other footage is available. The vectors stay in memory. Only
the scene labels travel with the selected moments. Distinct shots in the same
recording count toward the majority needed to match a template. Ambiguous frames
can abstain. No scene guesses are inserted into titles or sent to a remote service.

### What a picture shows

`pictureRead.ts` looks at every photo (and the poster of every video) once, in the thumbnails
job, and stores a `PictureRead` with the asset: palette, light, shot size, moods, subjects, the
occasion and its moment, quality and a fingerprint. Colour and light are measured; the rest is
the image half of SigLIP 2 base (Apache-2.0, 95 MB, CPU) against the descriptions in
`pictureWords.ts`, which ship encoded in `pictureVectors.ts` (`bench/picture-words.ts` writes
them). For an animal in a wide photo the same model finds the side with the head. Without the
model only colour and light are stored, and Auto edit works as it did before.

`packages/core/src/reel/concept.ts` turns the reads of a reel into the idea of an edit: order,
rhythm, movement, cuts and a grade per picture. `title.ts` beside it makes the small title such
an edit may open with ("beach until sunset"), in English only, from the same reads; where they
support none there is none. The language model was tried for it with the reads as facts: it
returned lists ("neon, lights") and inventions at about 15 s per answer, so it is not asked.

### What a video shows

The `film` job (`film/`) looks through a video once, after its proxy is made, and stores a
`FilmRead`: up to twelve stretches worth showing, each with a `PictureRead` of its own frame, and
the moments not to show. `track.ts` decodes the proxy at 8 small grey frames a second and
measures light, focus, the movement of the camera (shift of the row and column profiles) and
what moves in front of it, without a model; `parts.ts` leaves out shakes, sweeps, blur, a
lens still focusing, darkness and the first and last instant, and cuts what remains where least
moves. The job is `quiet`: it runs alone, only while no other job is queued or running, and
stops for any that comes. Without it, highlights cut the shots into pieces of three seconds.

Highlights rank those stretches (the user's trim still holds), and
`packages/core/src/reel/film.ts` lets the ideas for photos work with a recording that is shown
more than once. Talking footage is cut at the end of sentences, not on the beat
(`packages/core/src/ops/speech.ts`): the length is met with the choice of sentences, the pauses and
a pace within a few percent.

A vision-language model (Qwen3.5-4B with its own projector) described the test pictures well,
but took about a minute per reel on an integrated GPU, put them in an order no better than
this and wrote generic lines, so it is not used.

In Auto edit the language model ranks clips when there is transcript text or an
explicit topic. For silent clips without a brief the visual ranker uses measured
sharpness, exposure, contrast and movement. Copywriting remains independent.

Auto edit can use FFmpeg's fast cut scan for montages with at least two cuts
where all shots last between 0.6 and 10 seconds. Sparse or ambiguous results
still use TransNetV2 when installed. Explicit engine choices are respected.
On Windows, DirectML shot detection runs in a separate process. A native exit
or a 30-second stall without progress triggers a CPU retry. Setting
`CUDA_VISIBLE_DEVICES=-1` selects CPU by default. An explicit
`REELFORGE_SHOTS_PROVIDER` takes precedence.
Beat alignment and duration adjustments respect the next detected cut and the
next selected start in the same recording. With insufficient usable footage,
an edit can end early.

For new Auto edit scans FFmpeg also marks sustained black intervals of at
least 180 ms. The visual ranker skips those intervals and leaves one source
frame on either side for rounding. Speech ranking still follows the transcript.
Existing cached scans are reused without retroactive gap detection.
