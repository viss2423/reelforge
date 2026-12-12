/**
 * LLM benchmark over the fixed evaluation set (test/ai/fixtures/llm-transcripts.ts) through
 * the real pipeline: highlights (30 s target), copywriter and emphasis per transcript.
 *
 *   node apps/server/bench/llm.ts
 *
 * Env (all optional):
 *   DATA      data dir (default ~/.reelforge) — runtime + model discovery as in production
 *   SERVER    absolute llama-server path      MODEL   absolute GGUF path
 *   MTP       draft tokens (0 = off)          CACHE   --cache-ram MiB
 *   KV        f16 | q8_0                      UB      --ubatch-size
 *   TASKS     comma list of highlights,copy,emphasis (default all)
 *   REPS      passes over the set (default 2; the first includes the model load)
 *   AB=1      every task twice back to back, pretty-printed JSON (REELFORGE_LLM_COMPACT=off)
 *             and compact, alternating which goes first: a fair A/B on a busy host
 *
 * Prints one line per call and a JSON summary (medians of the warm passes) on the last line.
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeCopy } from '../src/ai/llm/copywriter.ts'
import { computeEmphasis } from '../src/ai/llm/emphasis.ts'
import { computeHighlights } from '../src/ai/llm/highlights.ts'
import { createLlm } from '../src/ai/llm/port.ts'
import {
  findLlmInstall,
  hasMtpHead,
  type LlmInstall,
  type LlmTuning,
} from '../src/ai/llm/runtime.ts'
import { buildSegments } from '../src/ai/llm/segments.ts'
import { EVAL_SET, toWords } from '../test/ai/fixtures/llm-transcripts.ts'

const env = process.env
const data = env.DATA ?? path.join(os.homedir(), '.reelforge')
const found = findLlmInstall({ bin: path.join(data, 'bin'), models: path.join(data, 'models') })
const server = env.SERVER ?? found?.server
const model = env.MODEL ?? found?.model
if (!server || !model || !existsSync(server) || !existsSync(model)) {
  console.error('no runtime/model (set DATA or SERVER + MODEL)')
  process.exit(1)
}
const tuning: Partial<LlmTuning> = {
  ...(env.MTP !== undefined ? { mtpDraft: Number(env.MTP) } : {}),
  ...(env.CACHE !== undefined ? { cacheRamMiB: Number(env.CACHE) } : {}),
  ...(env.KV === 'f16' || env.KV === 'q8_0' ? { kvType: env.KV } : {}),
  ...(env.UB !== undefined ? { ubatch: Number(env.UB) } : {}),
}
// REELFORGE_LLM_DEVICE (cpu / gpu / Vulkan1) and REELFORGE_LLM_THREADS emulate another host.
const install: LlmInstall = {
  device: 'auto',
  ...found,
  server,
  model,
  mtp: env.REELFORGE_LLM_SPEC !== 'off' && hasMtpHead(model),
}
const tasks = new Set((env.TASKS ?? 'highlights,copy,emphasis').split(','))
const reps = Number(env.REPS ?? 2)
const tmp = path.join(os.tmpdir(), `rf-llm-bench-${process.pid}`)
const llm = createLlm({
  paths: { bin: tmp, models: tmp, tmp },
  install: () => install,
  idleMs: 600_000,
  tuning,
  name: `bench-${process.pid}`,
})
let lastOut = 0
{
  const inner = llm.complete.bind(llm)
  llm.complete = async (req) => {
    const r = await inner(req)
    lastOut += r.completionTokens ?? 0
    return r
  }
}
if (env.VERBOSE) {
  const base = { ...llm }
  llm.complete = async (req) => {
    const r = await base.complete(req)
    console.log(
      `   call: prompt ${r.promptTokens} tok @ ${r.promptTokensPerSecond} tok/s, out ${r.completionTokens} tok @ ${r.tokensPerSecond} tok/s, ${r.ms} ms`,
    )
    if (env.VERBOSE === '2') console.log(r.text)
    return r
  }
}

interface Row {
  arm: string
  out: number
  rep: number
  id: string
  task: string
  ms: number
  tps: number
  ok: boolean
  note: string
}
const rows: Row[] = []
const norm = (w: string) =>
  w
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]/gu, '')

console.log(
  `# ${path.basename(path.dirname(server))} ${path.basename(model)} mtp=${install.mtp} tuning=${JSON.stringify(tuning)}`,
)
const t0 = performance.now()
for (let rep = 0; rep < reps; rep++) {
  for (const t of EVAL_SET) {
    const { words, sentenceOf } = toWords(t)
    const src = {
      assetId: 'a',
      kind: 'video' as const,
      start: 0,
      end: words.at(-1)!.end + 500_000,
      words,
    }
    const ab = env.AB === '1'
    const arms = ab
      ? rep % 2
        ? ['compact', 'pretty']
        : ['pretty', 'compact']
      : [env.REELFORGE_LLM_COMPACT === 'off' ? 'pretty' : 'compact']
    for (const arm of arms) {
      if (ab) env.REELFORGE_LLM_COMPACT = arm === 'pretty' ? 'off' : 'on'
      const guard = async (task: string, fn: () => Promise<void>): Promise<void> => {
        const s = performance.now()
        lastOut = 0
        try {
          await fn()
        } catch (err) {
          rows.push({
            arm,
            out: lastOut,
            rep,
            id: t.id,
            task,
            ms: performance.now() - s,
            tps: 0,
            ok: false,
            note: `ERROR ${(err as Error).message}`,
          })
        }
      }
      if (tasks.has('highlights'))
        await guard('highlights', async () => {
          const segs = buildSegments([src])
          const s = performance.now()
          const r = await computeHighlights({ sources: [src], target: 30_000_000, llm })
          const ms = performance.now() - s
          const sentence = (seg: number) =>
            sentenceOf[words.findIndex((w) => w.start >= segs[seg]!.start)]!
          const moments = r.variants[0]!.moments
          const hookHit = t.hooks.includes(sentence(moments[0]!.segment))
          const fillerFree = moments.every((m) => !t.filler.includes(sentence(m.segment)))
          rows.push({
            arm,
            out: lastOut,
            rep,
            id: t.id,
            task: 'highlights',
            ms,
            tps: r.tokensPerSecond ?? 0,
            ok: hookHit && fillerFree && r.ranker === 'llm',
            note: `hook=${hookHit} fillerFree=${fillerFree} ranker=${r.ranker}`,
          })
        })
      if (tasks.has('copy'))
        await guard('copy', async () => {
          const s = performance.now()
          const c = await writeCopy({
            llm,
            transcript: t.sentences.join(' '),
            language: t.language,
          })
          const ms = performance.now() - s
          const short = c.hooks.every((h) => h.split(/\s+/).length <= 9)
          const cjk = /[぀-ヿ㐀-鿿]/.test([...c.hooks, c.caption].join(' '))
          rows.push({
            arm,
            out: lastOut,
            rep,
            id: t.id,
            task: 'copy',
            ms,
            tps: c.tokensPerSecond ?? 0,
            ok: c.hooks.length >= 2 && short && c.hashtags.length >= 5 && !cjk,
            note: `hooks=${JSON.stringify(c.hooks)} tags=${c.hashtags.length} cjk=${cjk}`,
          })
        })
      if (tasks.has('emphasis'))
        await guard('emphasis', async () => {
          const s = performance.now()
          const e = await computeEmphasis({
            llm,
            words: words.map((w) => w.text),
            language: t.language,
            chapters: true,
          })
          const ms = performance.now() - s
          const labelled = new Set(t.keywords.map(norm))
          const hits = e.marks.filter((m) => labelled.has(norm(words[m.index]!.text))).length
          const precision = e.marks.length ? hits / e.marks.length : 0
          rows.push({
            arm,
            out: lastOut,
            rep,
            id: t.id,
            task: 'emphasis',
            ms,
            tps: e.tokensPerSecond ?? 0,
            ok: e.marks.length > 2 && precision >= 0.5,
            note: `marks=${e.marks.length} precision=${precision.toFixed(2)} chapters=${e.chapters.length} words=${e.marks
              .map((m) => words[m.index]!.text)
              .join('|')}`,
          })
        })
      const r = rows.at(-1)
      if (r)
        console.log(
          rows
            .slice(-tasks.size)
            .map(
              (x) =>
                `${x.rep} ${x.arm.padEnd(7)} ${x.id.padEnd(14)} ${x.task.padEnd(10)} ${(x.ms / 1000).toFixed(1).padStart(5)} s ${String(x.out).padStart(4)} tok ${x.tps.toFixed(1).padStart(5)} tok/s ${x.ok ? 'ok ' : 'BAD'} ${x.note}`,
            )
            .join('\n'),
        )
    }
  }
}
const info = await llm.info()
await llm.unload()
const median = (xs: number[]) => {
  const s = xs.toSorted((a, b) => a - b)
  return s.length ? s[s.length >> 1]! : 0
}
const arms1 = (task: string, arm: string): string =>
  new Set(rows.map((x) => x.arm)).size > 1 ? `${task}:${arm}` : task
const warm = rows.filter((r) => r.rep > 0 || reps === 1)
const summary: Record<string, unknown> = {
  runtime: path.basename(path.dirname(server)),
  model: path.basename(model),
  mtp: info?.speculative,
  tuning,
  totalS: Math.round((performance.now() - t0) / 100) / 10,
}
for (const task of tasks)
  for (const arm of new Set(rows.map((x) => x.arm))) {
    const r = warm.filter((x) => x.task === task && x.arm === arm)
    summary[arms1(task, arm)] = {
      medianS: Math.round(median(r.map((x) => x.ms)) / 100) / 10,
      totalS: Math.round(r.reduce((n, x) => n + x.ms, 0) / 100) / 10,
      medianOut: median(r.map((x) => x.out)),
      totalOut: r.reduce((n, x) => n + x.out, 0),
      medianTps: Math.round(median(r.map((x) => x.tps)) * 10) / 10,
      ok: `${r.filter((x) => x.ok).length}/${r.length}`,
    }
  }
console.log(JSON.stringify(summary))
