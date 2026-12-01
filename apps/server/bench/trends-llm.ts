/**
 * Trends daily-run LLM stage on the real model: the presets (captions ∥ hooks ∥ hashtags, then
 * templates) and the reel ideas for the top topics, asked together exactly as
 * TrendsService.refresh does, through one of the server's LLM instances.
 *
 *   node apps/server/bench/trends-llm.ts            (both instances, interactive first)
 *
 * Env: INSTANCES (default `main,batch`), PASSES (default `cold,warm`), VERBOSE (per-call timeline), DATA (default ~/.reelforge; models are only read).
 * `main` is sharedLlm (one slot, MTP), `batch` is sharedBatchLlm (BATCH_SLOTS slots, no MTP).
 * Each instance runs once cold (includes the model load) and once warm.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sharedBatchLlm, sharedLlm, unloadLlms } from '../src/ai/llm/index.ts'
import { buildCatalogue } from '../src/trends/catalogue.ts'
import { extractSignals } from '../src/trends/extract.ts'
import { llmGenerate, reelIdeas } from '../src/trends/generate.ts'
import { appleMusic } from '../src/trends/sources/apple-music.ts'
import { deezer } from '../src/trends/sources/deezer.ts'
import { parseRedditListing } from '../src/trends/sources/reddit.ts'
import { bundledPacks, fixture, fixtureCtx } from '../test/trends/helpers.ts'

const data = process.env.DATA ?? path.join(os.homedir(), '.reelforge')
const tmp = mkdtempSync(path.join(os.tmpdir(), 'rf-trends-bench-'))
const paths = { root: tmp, bin: path.join(data, 'bin'), models: path.join(data, 'models'), tmp }

const { manifests, index } = await bundledPacks()
const cat = buildCatalogue(manifests, index)
const signals = extractSignals(
  [
    { source: 'reddit', items: parseRedditListing(fixture('reddit-top.json')) },
    { source: 'apple-music', items: await appleMusic.fetch(fixtureCtx()) },
    { source: 'deezer', items: await deezer.fetch(fixtureCtx()) },
  ],
  new Date('2026-11-20T12:00:00'),
)
const topics = signals
  .filter((s) => s.kind === 'topic')
  .slice(0, 3)
  .map((s) => s.text)
const templates = manifests
  .flatMap((m) => m.templates.map((item) => ({ ref: `${m.id}/${item.id}`, item })))
  .slice(0, 30)

const results: Record<string, unknown> = {}
for (const name of (process.env.INSTANCES ?? 'main,batch').split(',')) {
  const inner = name === 'batch' ? sharedBatchLlm(paths) : sharedLlm(paths)
  let t0 = 0
  // Per-call timeline: start/end (s since the pass began), prompt/output tokens, speed.
  const llm: typeof inner = {
    ...inner,
    complete: async (req) => {
      const start = performance.now() - t0
      const r = await inner.complete(req)
      const end = performance.now() - t0
      const what =
        /Create \d+ [\w ]+?(?=[:.,])|Suggest \d+ hashtags|- [^\n]+$/.exec(req.prompt)?.[0] ?? '?'
      if (process.env.VERBOSE)
        console.log(
          `  ${(start / 1000).toFixed(1).padStart(6)} → ${(end / 1000).toFixed(1).padStart(6)} s  prompt ${r.promptTokens} @ ${r.promptTokensPerSecond}  out ${r.completionTokens} @ ${r.tokensPerSecond} tok/s  ${what.slice(0, 50)}`,
        )
      if (process.env.VERBOSE && (r.completionTokens ?? 0) < 20) console.log(`    ${r.text}`)
      return r
    },
  }
  for (const pass of (process.env.PASSES ?? 'cold,warm').split(',')) {
    const signal = new AbortController().signal
    t0 = performance.now()
    // Same order as TrendsService.refresh: presets first, then the ideas.
    const genP = llmGenerate({ llm, cat, signals, taken: new Set(), signal })
    const [gen, ideas] = await Promise.all([
      genP,
      reelIdeas({ llm, topics, templates, signals, signal }),
    ])
    const s = Math.round((performance.now() - t0) / 100) / 10
    const items = gen.captionStyles.length + gen.textPresets.length + gen.templates.length
    console.log(
      `${name} ${pass}: ${s} s, ${items} presets, ${ideas.ideas.length} ideas, ${gen.errors.length} errors, ${gen.tokensPerSecond ?? '?'} tok/s per call`,
    )
    results[`${name}_${pass}_s`] = s
  }
  await unloadLlms(paths)
}
console.log(JSON.stringify(results))
rmSync(tmp, { recursive: true, force: true })
