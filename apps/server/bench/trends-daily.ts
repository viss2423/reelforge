/**
 * The trends daily run end to end, exactly as the scheduled job runs it: live sources for the
 * configured regions → rank → LLM presets + templates + ideas → validate + thumbnails → pack,
 * on a fresh private data directory (the live database is never opened; runtime and models
 * are only read from DATA).
 *
 *   node apps/server/bench/trends-daily.ts
 *
 * Env: DATA (default ~/.reelforge, read only), RUNS (default 1), FORCE (default 1: refetch
 * every source like a manual refresh; 0 = only what is due, like the scheduled run after a
 * tick), INSTANCE (default `batch`: the multi-slot instance the server uses; `main` = one
 * MTP slot for everything, the previous setup), plus the usual TRENDS_* config (regions, keys). Prints the run's per-stage `ms` and
 * what was generated, one JSON line per run.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sharedBatchLlm, sharedLlm, unloadLlms } from '../src/ai/llm/index.ts'
import { loadConfig } from '../src/config.ts'
import { createLogger } from '../src/logger.ts'
import { PacksService } from '../src/packs/service.ts'
import { TrendsService, type TrendsSettings } from '../src/trends/service.ts'

const data = process.env.DATA ?? path.join(os.homedir(), '.reelforge')
const runs = Number(process.env.RUNS ?? 1)
const force = process.env.FORCE !== '0'
const root = mkdtempSync(path.join(os.tmpdir(), 'rf-trends-daily-'))
const paths = { root, bin: path.join(data, 'bin'), models: path.join(data, 'models'), tmp: root }
const config = loadConfig({ ...process.env, REELFORGE_DATA: root })
const log = createLogger({ logLevel: process.env.LOG_LEVEL ?? 'warn', prettyLogs: false })

const packs = new PacksService({
  root: path.join(root, 'packs'),
  bundledDir: config.repoPacksDir,
  url: config.packsUrl,
  appVersion: config.version,
  log,
})
await packs.init()
let settings: TrendsSettings | undefined
const trends = new TrendsService({
  dataRoot: root,
  packs,
  config: config.trends,
  llm: sharedLlm(paths, log),
  ...(process.env.INSTANCE === 'main' ? {} : { batchLlm: sharedBatchLlm(paths, log) }),
  log,
  ffmpeg: process.env.FFMPEG_PATH ?? 'ffmpeg',
  userAgent: `ReelForge/${config.version} (self-hosted trend engine; benchmark)`,
  settings: { get: () => settings, set: (v) => (settings = v) },
})
await trends.init()

try {
  for (let run = 1; run <= runs; run++) {
    const t0 = performance.now()
    const state = await trends.refresh(new AbortController().signal, () => {}, force)
    const s = Math.round(performance.now() - t0) / 1000
    const items = state.items.map((i) => i.collection)
    console.log(
      JSON.stringify({
        run,
        force,
        instance: process.env.INSTANCE ?? 'batch',
        s,
        ms: state.ms,
        templates: items.filter((c) => c === 'templates').length,
        textPresets: items.filter((c) => c === 'textPresets').length,
        captionStyles: items.filter((c) => c === 'captionStyles').length,
        hashtags: state.llmHashtags?.length ?? 0,
        ideas: state.ideas.length,
        llm: state.llm,
        sources: state.sources.map((x) => `${x.id}:${x.state}:${x.items}`).join(' '),
      }),
    )
  }
} finally {
  await trends.close()
  await unloadLlms(paths)
  rmSync(root, { recursive: true, force: true })
}
