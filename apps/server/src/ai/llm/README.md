# Local AI assistant (LLM)

A fully local language model that makes edits better: it picks the hook and the best moments
of your footage (**highlights**), writes hook titles, a post caption and hashtags in the
video's language (**copywriter**), chooses caption keywords/emoji and chapters
(**emphasis**), and powers the one-tap **Auto edit** (with Quick clean using highlights too).
Nothing leaves the host.

```ts
import { createLlm, type LlmPort } from './llm/index.ts'

interface LlmPort {
  available(): Promise<boolean>
  complete(req: {
    system?: string
    prompt: string
    schema?: object // JSON Schema → grammar-constrained decoding, output always parses
    maxTokens?: number
    temperature?: number
    signal?: AbortSignal
  }): Promise<{ text: string; json?: unknown; tokensPerSecond: number }>
}
```

`createLlm(deps)` is the port; `sharedLlm(paths)` is the process-wide instance the jobs use.
Other modules take an `LlmPort` and tests pass a fake.

## How it runs

- **Runtime**: llama.cpp `llama-server` (pinned release `b12830`, Vulkan build on
  Windows/Linux — it also holds the CPU backends incl. Zen 4 — Metal on Apple silicon),
  installed by `pnpm bootstrap` into `<data>/bin/llm-b12830/` (SHA-256 verified). Every
  pinned build gets its own folder; the server uses the newest (`runtime.ts`), falling back
  to the legacy `<data>/bin/llm/`, so an update never swaps DLLs under a running server.
- **Model**: `Qwen3.5-4B-MTP-Q4_K_M.gguf` — Qwen3.5 4B plus its multi-token-prediction
  head, run with **MTP speculative decoding** (`--spec-type draft-mtp
--spec-draft-n-max 2`). Automatic selections and older `default.json` files can use an
  installed MTP sibling. A newly recorded explicit selection uses the exact GGUF chosen at
  setup. If an MTP instance fails to start it retries
  without speculation on the same device (then GPU → CPU as before).
- **Device** (`devices.ts`, policy in `scripts/lib/hardware.ts`): the installed build is
  asked once for its GPUs (`llama-bench --list-devices`: name, memory, `uma` =
  integrated) and the server starts with an explicit `--device`: the discrete GPU with the
  most memory that holds the model plus 1 GB; else an integrated GPU with fp16 (measured
  against the larger of its reported memory and half the system RAM, since an iGPU may
  report only its firmware carve-out); else the CPU (`--device none`). All layers go to the
  chosen GPU (`-ngl 999`) also on an iGPU: the weights sit in the same RAM either way.
  `REELFORGE_LLM_DEVICE=cpu|gpu|Vulkan1` overrides. A GPU that fails to load still falls
  back to the CPU. On the T14 Gen 5 AMD (780M only) this is `--device Vulkan0`; on the
  RTX 4070 + Iris Xe dev host it is the RTX (`Vulkan0`) — the same device llama.cpp's own
  default picks there (verified: without `--device` it loads all 34 layers on Vulkan0 and
  leaves the Iris Xe unused), now named so Diagnostics can show it.
- **Model per host** (`pnpm bootstrap`, `chooseLlmModel` in `scripts/lib/llm.ts`): 9B only
  with a ≥ 8 GB discrete GPU or ≥ 32 GB RAM, 2B on ≤ 8 GB, else the 4B-MTP. The Windows
  updater checks the recommendation after a successful deployment. It may replace a previous
  automatic choice. A model selected explicitly at setup or installed by hand is kept.
- **Tuning** (`DEFAULT_TUNING` in `runtime.ts`): `--flash-attn on`, q8_0 KV cache,
  `--cache-ram 1024` (host-RAM prompt cache: consecutive calls with the same system prompt
  skip re-processing it), one slot.
- **Instances** (`index.ts`): `sharedLlm` (interactive, 5 min idle unload), `sharedSmallLlm`
  (Qwen3.5-2B for index-style tasks when installed and enabled, 90 s idle) and
  `sharedBatchLlm` (4 slots, no MTP, 60 s idle) for background batch work (the trends daily
  run). The batch and interactive instances never stay loaded side by side when one is idle;
  while the batch instance is busy, an interactive request takes its next free slot (ahead of
  queued batch calls) instead of loading a second copy, and warm-ups are skipped.
- **iGPU lock** (`../gpu.ts`): LLM requests and warm-ups hold a shared lease; GPU-heavy jobs
  (matting on DirectML, whisper on the GPU) take the exclusive lease, which waits for running
  LLM requests, unloads the LLMs and holds new requests back. CPU models (Parakeet ASR,
  YuNet/D-FINE reframe, beats, scenes) take no lease, so the LLM stays loaded and can load
  while ASR runs.
- **Warm-up**: `POST /api/ai/warm` (sent when the editor's AI panel opens) loads the LLM and
  the Parakeet sessions in the background, so the first AI tap does not wait for a load.
- **Lifecycle** (`llama.ts`): started lazily on the first request (or a warm-up) on a free
  loopback port with a random API key, reasoning off; unloaded when idle, on shutdown, and
  by GPU-heavy jobs. A pid file per instance lets the next boot kill one orphaned by a crash.
- **Scheduling**: the LLM jobs are resource class `ai` (concurrency 1) and requests run at
  most `tuning.parallel` at a time in the port.
- **Constrained output**: every structured call sends a JSON Schema
  (`response_format: json_schema`), compiled to a grammar by llama.cpp. Segment ids are an
  `enum` of the real ids, so answers always map onto real cut points.
- **Compact JSON**: left alone the model pretty-prints, and indentation/line breaks were
  ~40–50 % of its output tokens. Every structured call appends a formatting-only hint to the
  system prompt ("minified JSON on one line … write the values exactly as you otherwise
  would", `COMPACT_JSON_HINT` in `port.ts`); the grammar is unchanged. On the evaluation
  set an initial run used roughly half as many output tokens (5941 → 2966 over 31 calls).
  A later four-transcript comparison passed 4/4 for copy and emphasis in both modes.
  Highlights passed 3/4 with compact output and 4/4 with pretty output, with one extra
  filler segment in the compact Spanish result.
  Per-call tok/s drops (whitespace tokens were the MTP head's easiest guesses) but wall time
  falls. `REELFORGE_LLM_COMPACT=off` restores pretty output (`bench/llm.ts AB=1` compares
  both back to back). A whitespace-free _grammar_ was tried earlier and dropped: forcing the
  model off the tokens it wants gave 3.5–5.5 tok/s and empty lists.
- **Missing model**: `available()` is false; `highlights` falls back to the heuristic ranker,
  `copywriter`/`emphasis` fail with a clear message and the UI disables them with a hint.

## Tuning measurements (Nov 2026, reference host on AC power)

All on the reference host below while other builds/tests were running on it (CPU 50–99 %
busy), so absolute numbers are noisy; A/B pairs were run back to back.

`llama-bench -ngl 99 -fa 1 -p 512 -n 128 -r 3` (tok/s):

| model / build                                  | prompt (pp512) | generation (tg128) |
| ---------------------------------------------- | -------------- | ------------------ |
| Qwen3.5-4B Q4_K_M, b12588 (old pin)            | 150.9          | 8.2                |
| Qwen3.5-4B Q4_K_M, **b12830**                  | 166.6          | 9.3                |
| Qwen3.5-4B-MTP Q4_K_M, b12830 (no speculation) | 177.7          | 10.7               |
| Qwen3-4B-Instruct-2507 Q4_K_M (dense control)  | 198.3          | 13.9               |
| Granite-4.2-3B Q4_K_M (dense)                  | 205.9          | 13.9               |
| Qwen3.5-2B Q4_K_M                              | 443.4          | 23.9               |

- The Windows "Best performance" power mode changed nothing on AC (8.5 vs 9.3 tok/s, noise).
  The gap to the ~17–22 tok/s estimate is the architecture: Qwen3.5's Gated-DeltaNet layers
  run ~35 % slower on the 780M's Vulkan path than a dense 4B of similar size.
- **MTP speculative decoding** (llama-server, copywriter-style JSON-schema prompt, 6 runs
  each, ~330 output tokens): off 9.1 tok/s, draft 1 11.5, **draft 2 11.9 (+31 %, 55 %
  acceptance)**, draft 3 9.8 (acceptance falls to 44 %). Default: draft 2.
- End to end over the evaluation set (4 transcripts × highlights + copywriter + emphasis
  with chapters, `bench/llm.ts`): b12588 plain 375 s total (highlights median 37 s,
  copy 16.8 s, emphasis 43.2 s, one emphasis answer cut off) → b12830 + MTP + prompt cache
  367 s (highlights 31 s, copy 17 s, emphasis 43 s, all 12 tasks OK). Generation speed rose
  9 → 11–13 tok/s but the box was busier during the second run; the wall-time win under
  equal load is expected to follow the tok/s gain on the generation share (~70 % of each
  call).
- Dense alternatives (Qwen3-4B-2507, Granite 4.2 3B) generate ~45 % faster but were not
  switched to: Qwen3.5-4B's multilingual JSON/copy quality is what the eval set was tuned
  on; both are documented as candidates for a later quality A/B.
- **CUDA vs Vulkan on an NVIDIA dGPU** (Dec 2026; i9-13900H, RTX 4070 Laptop 8 GB, driver
  616.92, b12830 official `win-vulkan-x64` vs `win-cuda-12.4-x64` + cudart; Qwen3.5-9B
  Q4_K_M, `llama-bench -ngl 999 -fa 1 -p 512 -n 128 -r 5`, 4 alternating rounds each, only
  started with no other GPU process running): Vulkan (`-dev Vulkan0`, also what the default
  device selection picks) pp512 1512–1603, tg128 26.6–28.2 tok/s; CUDA pp512 1742–1759,
  tg128 29.2–29.8 tok/s. CUDA generates only ~8 % faster (+5…+12 % round to round) and
  processes prompts ~12 % faster, while its download is ~760 MB (build + cudart) against
  39 MB, so bootstrap keeps the Vulkan build on NVIDIA hosts too (`scripts/lib/llm.ts`).

- **iGPU vs CPU, approximation on the dev host** (Dec 2026; i9-13900H, Iris Xe as a stand-in
  for an iGPU-only machine, Qwen3.5-4B-MTP Q4_K_M, `llama-bench -fa 1 -p 512 -n 128`; the
  CPU was 47–98 % busy with other work, so the CPU rows are pessimistic): Iris Xe
  (`-dev Vulkan1`) pp512 99.9, tg128 5.5 tok/s; CPU (`-dev none -ngl 0`, 6–12 threads)
  pp512 14–20, tg128 0.7–2.8; RTX 4070 (`Vulkan0`) pp512 2673, tg128 33. Even a weaker
  iGPU than the 780M processes prompts several times faster than the CPU, which is why an
  iGPU with fp16 is preferred over the CPU when there is no discrete card.

## Jobs

| kind         | payload                                      | result                                                         |
| ------------ | -------------------------------------------- | -------------------------------------------------------------- |
| `highlights` | `{ sources[{assetId,start?,end?}], target }` | variants (`story`, `punchy`, `chrono`) of moments with reasons |
| `copywriter` | `{ assetIds[], language?, vibe?, topic? }`   | `{ hooks[3], caption, hashtags[5–10] }`                        |
| `emphasis`   | `{ words[], language?, chapters? }`          | `{ marks[{index,emoji?}], chapters[{index,title}] }`           |

Highlights never shows the model timestamps: footage becomes numbered _segments_
(`segments.ts`) — sentences for speech (split at punctuation, pauses and ~12 s, trimmed of
filler, padded so cuts never clip a word), shots (scene cuts, chunked to ~3 s) for footage
without speech, one segment per photo. Visual stats from the thumbnail sprite (exposure,
contrast, detail, motion) rank non-speech shots and give the model words like "bright ·
detailed · fast motion". `highlights.ts` fits the ranking to the 15/30/60 s target, keeps
the hook ≤ 5 s, ends on a call to action when there is one, and builds three variants.

## Models and benchmarks

Reference host: ThinkPad T15, Ryzen 7 PRO 8840U, Radeon 780M (8 GB addressable of 16 GB
shared), Windows 11, llama.cpp b12588 Vulkan, Q4_K_M, context 8192. Tasks: the fixed
evaluation set in `test/ai/fixtures/llm-transcripts.ts` (4 transcripts of ~60 s in English,
Spanish, German; ground-truth hooks/filler/keywords), through the real pipeline.

| model (GGUF Q4_K_M) | license    | file   | load               | gen tok/s (Vulkan)                                                       | peak RAM   | hook hit | highlights (60 s talk)                                    | copy                                        |
| ------------------- | ---------- | ------ | ------------------ | ------------------------------------------------------------------------ | ---------- | -------- | --------------------------------------------------------- | ------------------------------------------- |
| **Qwen3.5 4B**      | Apache-2.0 | 2.7 GB | 5–10 s             | 6.1–7.7                                                                  | 3.7–4.0 GB | 4/4      | 36–48 s                                                   | 26–34 s                                     |
| Qwen3.5 2B          | Apache-2.0 | 1.3 GB | 5 s                | 14.8                                                                     | 1.9 GB     | 4/4      | 28 s                                                      | 13 s, one answer mixed Chinese into English |
| Gemma 4 E4B         | Apache-2.0 | 5.0 GB | 66 s (first, cold) | —                                                                        | 5.6 GB     | —        | failed: output cut off at the token budget (verbose JSON) | failed                                      |
| Qwen3.5 9B          | Apache-2.0 | 5.7 GB | —                  | ≈3 (not run end to end: leaves too little RAM for the editor and FFmpeg) | ≈7 GB      | —        | —                                                         | —                                           |

Raw throughput, `llama-bench`, Qwen3.5 4B Q4_K_M: Vulkan 155–165 prompt tok/s and 7.4–7.9
generation tok/s; CPU-only 47 prompt tok/s and 6.7 generation tok/s (the iGPU wins prompt
processing 3.4×, generation is memory-bandwidth bound on both). The end-to-end CPU run of the
same tasks took several minutes per call because the benchmark ran while other work loaded
the CPU; treat the CPU path as a fallback.

Quality on the evaluation set (Qwen3.5 4B): the chosen hook was one of the labelled hooks in
4/4 transcripts, no greeting/filler was picked in 4/4 after the segmenter's greeting
filter, hooks were ≤ 8 words in the right language, 10 hashtags each, and keyword
precision (words the model highlighted that are on the labelled list) was 0.64–1.0.

**Why Qwen3.5 4B is the default**: it is the best quality that stays responsive — about 40 s
for a 60 s talk's highlights and ~30 s for the copy, 4 GB peak so the editor, FFmpeg and
whisper keep working — with strong multilingual JSON. The 2B is twice as fast but drifts
languages and writes weaker copy; the 9B and Gemma 4 E4B (about 5 GB on disk, 5.6 GB RAM, and
too verbose for tight token budgets) do not fit the 16 GB shared-memory budget comfortably.
Gemma 4's mmproj/MTP drafter and Qwen3.6 (only 27B/35B so far) were not options.

### December 2026 candidate comparison

The 16 GB ThinkPad T14 Gen 5 AMD has 14.7 GB available to Windows and shares it with the
Radeon 780M. Leave about 5–6 GB for the editor, FFmpeg and other ReelForge jobs. The XDNA1
NPU in this Ryzen 8840U has no supported path in the llama.cpp runtime shipped here.

ReelForge evaluated five GGUF files with llama.cpp b12830 on the Dell development laptop's
Iris Xe iGPU. The Chat score is intent accuracy across the 173-case corpus used for that
run. Copy and emphasis use four fixed multilingual fixtures. The memory columns are
separate sampled Windows counters. Their peaks may occur at different times, and they
should be compared separately. The result times include requests on a busy Dell, so use
the earlier 780M measurements for ThinkPad timing.

| GGUF                           | Chat             | Median model call | Copy | Emphasis | Peak private MiB | Peak GPU shared MiB |
| ------------------------------ | ---------------- | ----------------- | ---- | -------- | ---------------- | ------------------- |
| Qwen3.5-4B-MTP Q4_K_M          | 169/173          | 8.1 s             | 4/4  | 4/4      | 5,611            | 3,323               |
| Ministral 3 8B Instruct Q4_K_M | 169/173          | 7.7 s             | 4/4  | 4/4      | 6,155            | 5,499               |
| Granite 4.2 8B Q4_K_M          | 160/173          | 9.0 s             | 3/4  | 4/4      | 6,392            | 5,817               |
| Granite 4.2 3B Q4_K_M          | output truncated | —                 | 3/4  | 4/4      | 2,974            | 2,514               |
| Gemma 4 E4B QAT Q4_0           | output truncated | —                 | 3/4  | 1/4      | 6,338            | 3,090               |

All 102 requests routed directly to the rule parser in these completed Chat runs passed.
The remaining requests used the model. Qwen and Ministral tied on quality. Qwen's lower
memory use and the earlier end-to-end 780M measurements favor keeping Qwen3.5-4B-MTP as
the ThinkPad default. Granite 3B was smaller but could not complete the Chat suite within
the production token budget. Use the larger models only after measuring the actual host's
available memory alongside the editor and exports.

A separate serial CPU-only run on the same Dell capped llama.cpp at eight threads
(`llama-bench --device none -ngl 0 -t 8 -p 128 -n 64 -r 2`). With other development tasks
running, throughput was 10.2 prompt / 1.5 generation tokens/s for Qwen, 20.7 / 3.2 for
Granite 3B and 16.9 / 2.6 for Ministral 8B. That run did not use MTP speculation. It
measures the CPU fallback under load. The Radeon 780M remains the recommended device.

Streaming the production Chat schema on the eight-thread Dell CPU gave these times
in seconds. Each model first processed the full instruction prompt, then reused it
when answering the second request. Model load completed before the first request.

| GGUF           | Model load | Initial first token / total | Cached first token / total | Parsed JSON |
| -------------- | ---------- | --------------------------- | -------------------------- | ----------- |
| Qwen3.5-4B-MTP | 3.2        | 23.1 / 25.5                 | 1.1 / 3.5                  | 2/2         |
| Granite 4.2 3B | 3.0        | 22.3 / 29.4                 | 0.5 / 2.9                  | 2/2         |
| Ministral 3 8B | 7.4        | 53.5 / 61.5                 | 1.0 / 6.1                  | 2/2         |

Qwen returned only the requested intent in both samples. Granite added a shortening step
to the English request, and Ministral added a music change. The cached request asked to
darken the reel in Spanish. A cold CPU prompt can take substantially longer than a
cached request, so the production planner keeps the rule path for common requests.

The integrated Ask-to-edit corpus passed 51/51 with Qwen3.5-4B-MTP on the eight-thread
CPU run. All 26 model calls parsed, with a 3.7 s median including the initial request.
The other 25 requests ran directly through the rule parser.

On the expanded 256-request Chat corpus, the initial integration scored 246/256. All
78 model calls parsed, with a 9.1 s median, and all 178 rule-only requests passed.
Follow-up guards keep explicitly preserved effects, reject unsupported clip operations,
and maintain the requested clip and direction. The real-model replay of the ten initial
misses passed 10/10 after the fixes. Seven of those commands used the model and three
ran through the parser.

The subsequent complete replay scored 255/256. All 74 model requests completed and
parsed, with a 3.8 s median, and all 182 rule-only requests passed. The remaining miss,
`undo taht`, now routes to Undo without loading the model and passed its targeted
replay. Windows restarted during the next full run, so these measurements retain the
255/256 result from the completed run.

## Switching models

```
pnpm bootstrap -- --llm-model qwen3.5-2b      # qwen3.5-4b-mtp (default) | qwen3.5-4b | qwen3.5-2b | qwen3.5-9b | none
```

The chosen file is recorded in `<data>/models/llm/default.json`. Any other GGUF dropped
into that folder works: set `REELFORGE_LLM_MODEL` to its file name (or an absolute path).
`REELFORGE_LLM_DEVICE=cpu` forces CPU inference, `REELFORGE_LLM_SPEC=off` turns MTP off,
`REELFORGE_LLM_SMALL=on` routes caption emphasis to an installed Qwen3.5-2B, and
`REELFORGE_LLM_SERVER` points at another llama-server.

Benchmark: `node apps/server/bench/llm.ts` (env: SERVER, MODEL, MTP, CACHE, KV, UB, TASKS,
REPS, VERBOSE). Set `REELFORGE_LLM_DEVICE=cpu` and `REELFORGE_LLM_THREADS=8` to reproduce
the limited-thread CPU fallback.

Chat understanding: `node apps/server/bench/chat-eval.ts` scores `planChat` on the shared
corpus (`packages/core/test/chat-corpus.ts`). The editor keeps a private learning log on
the host (`<data>/assist/requests.jsonl`, `/api/assist/log`, Settings → Advanced →
"Requests the AI couldn't do"): chat and Ask-to-edit requests that were not understood or
were undone right after they ran (request text, intent names, outcome and reader only; the
newest 500). `LOG=1` (or `LOG=only`) also runs those requests through `planChat` and prints
what the model would do now, plus corpus lines to label and add.

## Tests

`test/ai/llm.test.ts` (unit: runtime discovery/argv, lifecycle with a fake child process —
lazy start, serialisation, GPU→CPU fallback, idle unload, abort — prompts, schemas, parsing,
fitting, jobs), `test/ai/llm.integration.test.ts` (real model, gated: skipped with a printed
reason without the runtime/model; override with `REELFORGE_LLM_TEST_SERVER` /
`REELFORGE_LLM_TEST_MODEL`).
