/**
 * Real-model timings for the editing-assistant steps (not part of `pnpm test`):
 *
 *   node apps/server/test/ai/assist.bench.ts
 *
 * Uses the installed llama.cpp runtime + model from `REELFORGE_DATA` (default ~/.reelforge)
 * and the fixed evaluation transcripts: ask-to-edit plans, emphasis (Auto zoom's key words),
 * caption translation and shorts ranking. Prints one JSON line per step.
 */
import os from 'node:os'
import path from 'node:path'
import { captionPhrases, type Us, type Word } from '@reelforge/core'
import { planEdit } from '../../src/ai/assist/plan.ts'
import { computeShorts } from '../../src/ai/assist/shorts.ts'
import { translatePhrases } from '../../src/ai/assist/translate.ts'
import { computeEmphasis } from '../../src/ai/llm/emphasis.ts'
import { createLlm } from '../../src/ai/llm/port.ts'
import { EVAL_SET, toWords } from './fixtures/llm-transcripts.ts'

const data = process.env.REELFORGE_DATA ?? path.join(os.homedir(), '.reelforge')
const llm = createLlm({
  paths: {
    bin: path.join(data, 'bin'),
    models: path.join(data, 'models'),
    tmp: path.join(os.tmpdir(), 'rf-assist-bench'),
  },
  idleMs: 60_000,
})

// Output tokens since the last log line (REELFORGE_LLM_COMPACT=off compares pretty JSON).
let out = 0
const complete = llm.complete.bind(llm)
llm.complete = async (req) => {
  const r = await complete(req)
  out += r.completionTokens ?? 0
  return r
}
const log = (step: string, ms: number, extra: Record<string, unknown> = {}) => {
  process.stdout.write(`${JSON.stringify({ step, ms: Math.round(ms), out, ...extra })}\n`)
  out = 0
}

const time = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const t = performance.now()
  const r = await fn()
  return [r, performance.now() - t]
}

try {
  if (!(await llm.available())) throw new Error(`no LLM installed under ${data}`)
  // Warm-up (model load) measured on its own.
  const [, load] = await time(() => llm.complete({ prompt: 'Say OK.', maxTokens: 4 }))
  log('model load + first token', load, { model: (await llm.info())?.model })

  const ctx = { duration: 60_000_000, hasCaptions: true, hasMusic: true, language: 'en' }
  for (const request of [
    'make it 15 s',
    'remove the pauses and add captions',
    'make the hook punchier and zoom on key words',
    'translate the captions to spanish',
    // Not understood by the keyword parser: these reach the model.
    'hazlo de quince segundos con subtítulos',
    'Untertitel auf Deutsch bitte',
  ]) {
    const [r, ms] = await time(() => planEdit({ request, context: ctx, llm }))
    log('ask-to-edit plan', ms, {
      request,
      actions: r.actions,
      ranker: r.ranker,
      tps: r.tokensPerSecond,
    })
  }

  const en = toWords(EVAL_SET[0]!).words
  const [em, emMs] = await time(() => computeEmphasis({ llm, words: en.map((w) => w.text) }))
  log('emphasis (auto zoom key words, 60 s talk)', emMs, {
    marks: em.marks.length,
    words: en.length,
  })

  const phrases = captionPhrases(en).map((p) => p.text)
  const [tr, trMs] = await time(() => translatePhrases({ llm, phrases, to: 'es', from: 'en' }))
  log('translate captions en→es (60 s talk)', trMs, {
    phrases: phrases.length,
    sample: tr.lines.slice(0, 2),
    tps: tr.tokensPerSecond,
  })

  // A ~4 min "long video": the four evaluation talks back to back.
  const long: Word[] = []
  let offset: Us = 0
  for (const t of EVAL_SET) {
    const ws = toWords(t).words
    for (const w of ws) long.push({ ...w, start: w.start + offset, end: w.end + offset })
    offset += (ws.at(-1)?.end ?? 0) + 2_000_000
  }
  const source = { assetId: 'long', kind: 'video' as const, start: 0, end: offset, words: long }
  const [h, hMs] = await time(() => computeShorts({ source, target: 30_000_000, count: 4 }))
  log('shorts heuristic (4 min)', hMs, { shorts: h.shorts.length })
  const [sh, shMs] = await time(() => computeShorts({ source, target: 30_000_000, count: 4, llm }))
  log('shorts with LLM (4 min)', shMs, {
    shorts: sh.shorts.map((s) => ({ title: s.title, score: s.score })),
    tps: sh.tokensPerSecond,
  })
} finally {
  await llm.unload()
}
