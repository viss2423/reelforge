#!/usr/bin/env node
/**
 * ReelForge bootstrap (`pnpm bootstrap`): checks prerequisites and installs the local AI
 * toolchain into the data dir (REELFORGE_DATA, default ~/.reelforge):
 *
 *   bin/whisper/whisper-cli(.exe)        whisper.cpp, fastest prebuilt build for this host
 *   models/whisper/ggml-*.bin            speech-to-text models (--models)
 *   models/face/yunet.onnx               face detector for auto-reframe
 *   models/rnnoise/sh.rnnn               voice denoiser for FFmpeg arnndn
 *   models/beats|objects|saliency/       neural beat tracker, person detector, saliency (ai-models.ts)
 *   models/shots, models/denoise/        TransNetV2 shot cuts, DeepFilterNet3 Clean voice (ai-models.ts)
 *   models/matte/*.onnx                  subject matting (AI background removal)
 *   bin/llm-<tag>/llama-server(.exe)     llama.cpp (Vulkan) for the local AI assistant
 *   models/asr/parakeet-tdt-0.6b-v3-int8/ Parakeet-TDT speech recognition (CPU, 25 languages)
 *   models/llm/*.gguf                    instruction model (--llm-model; auto: by RAM/GPU)
 *   host-profile.json                    RAM, GPUs and why each build/model was chosen
 *                                        (Settings → Diagnostics → Host profile)
 *
 * Idempotent and resumable: re-running skips verified files and resumes partial downloads.
 * Every download is SHA-256 verified.
 */
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { checkFfmpeg, checkNode } from './lib/checks.ts'
import { AI_MODELS, PICTURE_MODEL } from './lib/ai-models.ts'
import { extractPinned } from './lib/archive.ts'
import { download } from './lib/download.ts'
import {
  DEFAULT_WHISPER_MODELS,
  FACE_MODEL,
  RNNOISE_MODEL,
  WHISPER_MODELS,
} from './lib/manifest.ts'
import { MATTE_MODELS } from './lib/matte.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { formatBytes, formatTable } from './lib/progress.ts'
import {
  activeModelWasAuto,
  HOST_PROFILE_FILE,
  nominalRamGb,
  probeLlamaDevices,
} from './lib/hardware.ts'
import {
  chooseLlmModel,
  DEFAULT_LLM_MODEL,
  installLlamaCpp,
  LLAMA_SERVER,
  llamaBinDir,
  LLM_MODELS,
  readActiveModel,
  setActiveModel,
} from './lib/llm.ts'
import { installWhisper } from './lib/whisper.ts'

const HELP = `Usage: pnpm bootstrap [-- options]

Options:
  --models <list>        Comma-separated whisper models (default: ${DEFAULT_WHISPER_MODELS.join(',')})
                         Available: ${WHISPER_MODELS.map((m) => m.id).join(', ')}
  --skip-models          Do not download any models
  --llm-model <id>       AI assistant model, "auto" (default) or "none" to skip. auto keeps
                         the installed model, else picks by RAM/GPU: ${DEFAULT_LLM_MODEL} on
                         16 GB (shared-memory iGPU) hosts, qwen3.5-9b with a >= 8 GB
                         discrete GPU or >= 32 GB RAM, qwen3.5-2b on <= 8 GB
                         Available: ${LLM_MODELS.map((m) => m.id).join(', ')}
                         An automatic pick follows a changed recommendation on re-runs; a
                         model chosen with --llm-model (or found installed) is kept.
  --llm-only             Only the llama.cpp runtime and the AI model (the updater runs this
                         after each deploy, so a new default model is downloaded)
  --force                Re-download everything, ignoring verified local copies
  --cpu-only             Never pick a GPU build of whisper.cpp
  --whisper-build <b>    Force a whisper.cpp build: cpu | blas | cuda | vulkan
  --data <dir>           Data directory (default: $REELFORGE_DATA or ~/.reelforge)
  -h, --help             Show this help
`

const { values: args } = parseArgs({
  options: {
    models: { type: 'string' },
    'skip-models': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    'cpu-only': { type: 'boolean', default: false },
    'whisper-build': { type: 'string' },
    'llm-model': { type: 'string' },
    'llm-only': { type: 'boolean', default: false },
    data: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
  strict: true,
})

if (args.help) {
  process.stdout.write(HELP)
  process.exit(0)
}

const dataDir = path.resolve(
  args.data ?? process.env.REELFORGE_DATA ?? path.join(os.homedir(), '.reelforge'),
)
const BUILDS = ['cpu', 'blas', 'cuda', 'vulkan']
if (args['whisper-build'] && !BUILDS.includes(args['whisper-build'])) {
  process.stderr.write(`--whisper-build must be one of ${BUILDS.join(', ')}\n`)
  process.exit(2)
}

const modelIds = args.models
  ? args.models
      .split(',')
      .map((s) =>
        s
          .trim()
          .replace(/^ggml-/, '')
          .replace(/\.bin$/, ''),
      )
      .filter(Boolean)
  : [...DEFAULT_WHISPER_MODELS]
const unknown = modelIds.filter((id) => !WHISPER_MODELS.some((m) => m.id === id))
if (unknown.length) {
  process.stderr.write(
    `Unknown model(s): ${unknown.join(', ')}\nAvailable: ${WHISPER_MODELS.map((m) => m.id).join(', ')}\n`,
  )
  process.exit(2)
}

const llmModelId = args['llm-model'] ?? 'auto'
if (
  llmModelId !== 'none' &&
  llmModelId !== 'auto' &&
  !LLM_MODELS.some((m) => m.id === llmModelId)
) {
  process.stderr.write(
    `Unknown --llm-model ${llmModelId}
Available: ${LLM_MODELS.map((m) => m.id).join(', ')}, auto, none
`,
  )
  process.exit(2)
}

/** What this run found and chose, written to <data>/host-profile.json for Diagnostics. */
const cpus = os.cpus()
const profile = {
  updatedAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  cpu: cpus[0]?.model.trim() ?? 'unknown',
  cpuThreads: os.availableParallelism(),
  ramBytes: os.totalmem(),
  ramGb: nominalRamGb(os.totalmem()),
  gpus: null,
}

/** @type {Array<{ item: string, status: string, detail: string, ok: boolean, required: boolean }>} */
const summary = []
const controller = new AbortController()
process.once('SIGINT', () => controller.abort(new Error('interrupted — re-run to resume')))

const log = (msg) => process.stderr.write(`${msg}\n`)

log(`ReelForge setup → ${dataDir}\n`)

const llmOnly = args['llm-only']

// 1. Prerequisites
const node = checkNode()
const ffmpegChecks = llmOnly ? [] : await checkFfmpeg()
for (const c of [node, ...ffmpegChecks]) {
  summary.push({
    item: c.name,
    status: c.ok ? 'ok' : c.required ? 'MISSING' : 'warn',
    detail: c.detail,
    ok: c.ok,
    required: c.required,
  })
  if (!c.ok && c.fix) log(`! ${c.name}: ${c.detail}\n  fix: ${c.fix}`)
}

/** Run one install step, recording the outcome without aborting the remaining steps. */
const step = async (item, required, fn) => {
  try {
    const { status, detail } = await fn()
    summary.push({ item, status, detail, ok: status !== 'unsupported', required })
  } catch (err) {
    if (controller.signal.aborted) throw err
    log(`! ${item}: ${err instanceof Error ? err.message : String(err)}`)
    summary.push({
      item,
      status: 'FAILED',
      detail: err instanceof Error ? err.message : String(err),
      ok: false,
      required,
    })
  }
}

const fetchPinned = (file) => async () => {
  const r = await download({
    url: file.url,
    dest: path.join(dataDir, file.dest),
    sha256: file.sha256,
    size: file.size,
    label: file.id,
    force: args.force,
    signal: controller.signal,
  })
  const extracted = await extractPinned(dataDir, file)
  return {
    status: r.status,
    detail: `${formatBytes(r.size)}  sha256 ${r.sha256.slice(0, 12)}…${extracted ? `  (${extracted} files extracted)` : ''}`,
  }
}

try {
  // 2. whisper.cpp
  if (!llmOnly)
    await step('whisper.cpp', true, async () => {
      const r = await installWhisper({
        dataDir,
        cpuOnly: args['cpu-only'],
        force: args.force,
        signal: controller.signal,
        ...(args['whisper-build'] ? { build: args['whisper-build'] } : {}),
      })
      if (r.build && r.reason) {
        profile.whisper = { build: r.build, reason: r.reason }
        log(`whisper.cpp: ${r.reason}`)
      }
      return r
    })

  // 3. Models
  if (llmOnly) {
    // The updater's run: the assistant below, and the model that reads the pictures.
    await step(`${PICTURE_MODEL.id} model`, false, fetchPinned(PICTURE_MODEL))
  } else if (args['skip-models']) {
    summary.push({
      item: 'models',
      status: 'skipped',
      detail: '--skip-models',
      ok: true,
      required: false,
    })
  } else {
    for (const id of modelIds) {
      const model = WHISPER_MODELS.find((m) => m.id === id)
      if (model) await step(`whisper model ${id}`, id === modelIds[0], fetchPinned(model))
    }
    await step('face model (YuNet)', false, fetchPinned(FACE_MODEL))
    await step('RNNoise model', false, fetchPinned(RNNOISE_MODEL))
    for (const m of AI_MODELS) await step(`${m.id} model`, false, fetchPinned(m))
    for (const m of MATTE_MODELS) await step(`matting model ${m.id}`, false, fetchPinned(m))
  }

  // 4. Local AI assistant (optional: features fall back or explain what is missing).
  if (llmModelId !== 'none' && !args['skip-models']) {
    await step('llama.cpp', llmOnly, () =>
      installLlamaCpp({ dataDir, force: args.force, signal: controller.signal }),
    )
    // The GPUs as the LLM runtime sees them (memory, integrated or discrete) pick the model.
    const gpus = await probeLlamaDevices(path.join(llamaBinDir(dataDir), LLAMA_SERVER))
    profile.gpus = gpus ?? null
    log(
      `Host: ${profile.ramGb} GB RAM · ${
        gpus === undefined
          ? 'GPUs unknown (llama-server did not run)'
          : gpus.length
            ? gpus
                .map(
                  (g) =>
                    `${g.name} (${g.integrated ? 'integrated' : 'discrete'}, ${(g.totalMiB / 1024).toFixed(1)} GB)`,
                )
                .join(', ')
            : 'no GPU'
      }`,
    )
    const current = await readActiveModel(dataDir)
    const active = current?.model
    const recorded = await readFile(path.join(dataDir, HOST_PROFILE_FILE), 'utf8')
      .then((t) => JSON.parse(t)?.llm)
      .catch(() => undefined)
    const requested = llmModelId === 'auto' ? undefined : llmModelId
    const auto = !requested && (!active || (current?.auto ?? activeModelWasAuto(recorded, active)))
    const choice = chooseLlmModel({
      requested,
      active,
      activeAuto: auto,
      host: { totalRamBytes: os.totalmem(), gpus: gpus ?? [] },
    })
    if (active && !requested && !LLM_MODELS.some((m) => path.basename(m.dest) === active)) {
      log(`AI model: keeping the custom model ${active} (recommended: ${choice.recommended.id})`)
    } else {
      log(`AI model: ${choice.model.id} — ${choice.reason}`)
      await step(`AI model ${choice.model.id}`, llmOnly, async () => {
        const r = await fetchPinned(choice.model)()
        await setActiveModel(dataDir, choice.model, auto)
        profile.llm = {
          model: choice.model.id,
          file: path.basename(choice.model.dest),
          recommended: choice.recommended.id,
          reason: choice.reason,
          auto,
        }
        return r
      })
    }
  }
} catch (err) {
  log(`\nAborted: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 130
}

try {
  // A partial run (--skip-models, --llm-model none) keeps what an earlier run recorded.
  const file = path.join(dataDir, HOST_PROFILE_FILE)
  const before = await readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => ({}))
  const now = Object.fromEntries(Object.entries(profile).filter(([, v]) => v != null))
  await writeFile(file, `${JSON.stringify({ ...before, ...now }, null, 2)}\n`)
} catch {
  // Diagnostics only; the data dir may not exist when everything failed.
}

log(
  `\n${formatTable(
    ['Component', 'Status', 'Details'],
    summary.map((s) => [s.item, s.status, s.detail]),
  )}\n`,
)

const failedRequired = summary.filter((s) => !s.ok && s.required)
if (failedRequired.length) {
  log(
    `Setup incomplete: ${failedRequired.map((s) => s.item).join(', ')}. Fix the items above and re-run \`pnpm bootstrap\`.`,
  )
  process.exitCode ||= 1
} else if (!process.exitCode) {
  const warnings = summary.filter((s) => !s.ok)
  log(
    warnings.length
      ? `Setup complete with warnings (${warnings.map((s) => s.item).join(', ')}): related features stay disabled until fixed.`
      : 'Setup complete. Start ReelForge with `pnpm start`.',
  )
}
