/**
 * Reel-chat understanding through the real local model: every request of the shared corpus
 * (packages/core/test/chat-corpus.ts) through `planChat`, scored against what a correct
 * reading must and must not contain. Also scores the old routing (keywords whenever any
 * keyword matched, the model only for the rest) on the same model, for comparison.
 *
 *   node apps/server/bench/chat-eval.ts
 *   CORPUS=hard node apps/server/bench/chat-eval.ts   (typos, slang, emoji, other languages…)
 *   CORPUS=all node apps/server/bench/chat-eval.ts
 *   LOG=1 node apps/server/bench/chat-eval.ts      (also the host's learning log)
 *   LOG=only node apps/server/bench/chat-eval.ts   (the learning log alone)
 *
 * With LOG, the requests the chat / Ask bar could not do (`<DATA>/assist/requests.jsonl`,
 * Settings → Advanced) run through `planChat` unlabeled: each prints what the model would
 * do now and a corpus line to paste into packages/core/test/chat-corpus.ts once the right
 * `expect` / `forbid` is filled in.
 *
 * The hard corpus (packages/core/test/chat-corpus-hard.ts) also prints a score per category
 * and the keyword parser's own score where it answers alone (a wrong keyword answer is a
 * wrong edit the model never got to see).
 *
 * SURFACE=ask scores the Ask bar's `planEdit` instead, on the cases about its operations
 * and the asks nothing can do.
 *
 * Env: DATA (default ~/.reelforge), SERVER + MODEL (override discovery), CORPUS (plain |
 * hard | all, default plain), SURFACE (chat | ask), ONLY (substring filter on the request),
 * ONLY_REGEX (regular expression filter on the request), LOG (1 | only).
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  EDIT_OPS,
  chatModelReason,
  intentToRaw,
  parseChatRequest,
  parseEditRequest,
  type ChatIntent,
} from '@reelforge/core'
import { planChat, type ChatContext } from '../src/ai/assist/chat.ts'
import { planEdit } from '../src/ai/assist/plan.ts'
import { AssistLog, assistLogFile } from '../src/ai/assist/log.ts'
import { createLlm } from '../src/ai/llm/port.ts'
import { findLlmInstall, hasMtpHead, type LlmInstall } from '../src/ai/llm/runtime.ts'
import {
  CHAT_CORPUS,
  chatCaseCorrect,
  chatRequestFor,
} from '../../../packages/core/test/chat-corpus.ts'
import { CHAT_CORPUS_HARD } from '../../../packages/core/test/chat-corpus-hard.ts'

const env = process.env
const data = env.DATA ?? path.join(os.homedir(), '.reelforge')
const found = findLlmInstall({ bin: path.join(data, 'bin'), models: path.join(data, 'models') })
const server = env.SERVER ?? found?.server
const model = env.MODEL ?? found?.model
if (!server || !model || !existsSync(server) || !existsSync(model)) {
  console.error('no runtime/model (set DATA or SERVER + MODEL)')
  process.exit(1)
}
// REELFORGE_LLM_DEVICE (cpu / gpu / Vulkan1) and REELFORGE_LLM_THREADS emulate another host.
const install: LlmInstall = {
  device: 'auto',
  ...found,
  server,
  model,
  mtp: env.REELFORGE_LLM_SPEC !== 'off' && hasMtpHead(model),
}
const tmp = path.join(os.tmpdir(), `rf-chat-eval-${process.pid}`)
const llm = createLlm({
  paths: { bin: tmp, models: tmp, tmp },
  install: () => install,
  idleMs: 600_000,
  name: `chat-eval-${process.pid}`,
})
// Per call: prompt tokens actually processed (the cached system prompt excluded) and
// generated tokens, so the latency on another GPU follows from its pp / tg speeds.
const tokens: { prompt: number; out: number }[] = []
let modelRequests = 0
{
  const inner = llm.complete.bind(llm)
  llm.complete = async (req) => {
    modelRequests++
    const timeout = AbortSignal.timeout(180_000)
    const r = await inner({
      ...req,
      signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
    })
    tokens.push({ prompt: r.promptTokens ?? 0, out: r.completionTokens ?? 0 })
    return r
  }
}

const context: ChatContext = { duration: 32e6, clips: 6, hasCaptions: true, hasMusic: true }
const names = (intents: readonly ChatIntent[]) => intents.map((i) => String(intentToRaw(i).intent))
const correct = chatCaseCorrect

let ok = 0
let okOld = 0
const ms: number[] = []
const which = env.CORPUS ?? 'plain'
const ask = env.SURFACE === 'ask'
const selection = env.ONLY_REGEX ? new RegExp(env.ONLY_REGEX, 'u') : undefined
const isOp = (n: string) => (EDIT_OPS as readonly string[]).includes(n)
const plain = CHAT_CORPUS.map((c) => ({ ...c, category: 'plain' }))
const corpus = (
  env.LOG === 'only'
    ? []
    : which === 'hard'
      ? CHAT_CORPUS_HARD
      : which === 'all'
        ? [...plain, ...CHAT_CORPUS_HARD]
        : plain
)
  .filter((c) => !env.ONLY || c.q.includes(env.ONLY))
  .filter((c) => !selection || selection.test(c.q))
  // The Ask bar only has the edit operations: the cases about those, and the impossible ones.
  .filter(
    (c) =>
      !ask ||
      (c.expect.length || c.oneOf?.length
        ? [...c.expect, ...(c.oneOf ?? [])].every((n) => isOp(n))
        : !c.forbid?.length),
  )
const categories = new Map<string, { ok: number; n: number }>()
let keywordAlone = 0
let keywordAloneBad = 0
for (const c of corpus) {
  // "That one" is resolved against the previous request, as the editor does.
  const q = chatRequestFor(c)
  const turn = c.previous ? { ...context, previous: c.previous } : context
  // oxlint-disable-next-line no-await-in-loop
  const r = await (
    ask
      ? planEdit({ request: q, context, llm }).then((p) => ({ ...p, intents: [] }))
      : planChat({ request: q, context: turn, llm })
  ).catch((err: unknown) => {
    console.error(`Model error for ${JSON.stringify(c.q)}: ${String(err)}`)
    return undefined
  })
  const got = r ? ('actions' in r ? r.actions.map((a) => a.op) : names(r.intents)) : []
  const keywords = ask
    ? parseEditRequest(q).map((action): ChatIntent => ({ kind: 'edit', action }))
    : parseChatRequest(q)
  // Old routing: any keyword hit answered alone.
  const old = keywords.length ? names(keywords) : got
  const pass = r !== undefined && correct(c, got)
  const passOld = (r !== undefined || keywords.length > 0) && correct(c, old)
  ok += Number(pass)
  okOld += Number(passOld)
  const cat = categories.get(c.category) ?? { ok: 0, n: 0 }
  categories.set(c.category, { ok: cat.ok + Number(pass), n: cat.n + 1 })
  if (r?.ranker === 'keywords' && keywords.length) {
    keywordAlone++
    keywordAloneBad += Number(!pass)
  }
  if (r?.ranker === 'llm') ms.push(r.ms)
  const ranker =
    r?.ranker === 'llm' ? `llm:${chatModelReason(q, keywords) ?? ''}` : (r?.ranker ?? 'error')
  console.log(
    `${pass ? 'ok ' : 'BAD'} ${passOld ? 'ok ' : 'BAD'} ${c.category.padEnd(8)} ${ranker.padEnd(14)} ${String(r?.ms ?? '-').padStart(5)} ms  ${JSON.stringify(c.q).padEnd(50)} → ${got.join(', ') || '(none)'}`,
  )
}
ms.sort((a, b) => a - b)
const mid = (xs: number[], q = 0.5): number => {
  const s = xs.toSorted((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0
}
if (corpus.length)
  console.log(
    JSON.stringify({
      model: path.basename(model),
      corpus: which,
      surface: ask ? 'ask' : 'chat',
      correct: `${ok}/${corpus.length}`,
      oldRouting: `${okOld}/${corpus.length}`,
      keywordsAlone: `${keywordAlone - keywordAloneBad}/${keywordAlone} right`,
      modelCalls: ms.length,
      modelRequests,
      completedModelRequests: tokens.length,
      medianMs: ms[Math.floor(ms.length / 2)] ?? 0,
      // Warm calls only (the first one loads the model and fills the prompt cache).
      medianPromptTokens: mid(tokens.slice(1).map((t) => t.prompt)),
      medianOutTokens: mid(tokens.slice(1).map((t) => t.out)),
      p90OutTokens: mid(
        tokens.slice(1).map((t) => t.out),
        0.9,
      ),
      ...(categories.size > 1
        ? { byCategory: Object.fromEntries([...categories].map(([k, v]) => [k, `${v.ok}/${v.n}`])) }
        : {}),
    }),
  )

if (env.LOG) {
  // Unlabeled: what the chat would do now with each logged request (newest first, once).
  const file = assistLogFile(data)
  const seen = new Set<string>()
  const entries = (await new AssistLog(file).list()).filter((e) => {
    const key = e.request.trim().toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  console.log(`\nlearning log: ${entries.length} distinct request(s) from ${file}`)
  const known = new Set(CHAT_CORPUS.map((c) => c.q.trim().toLowerCase()))
  for (const e of entries) {
    // oxlint-disable-next-line no-await-in-loop
    const r = await planChat({ request: e.request, context, llm })
    const now = names(r.intents)
    const then = e.intents.length ? e.intents.join(', ') : '(none)'
    console.log(
      `${e.surface.padEnd(4)} ${e.outcome.padEnd(14)} ${e.ranker.padEnd(8)} ${JSON.stringify(e.request).padEnd(50)} then: ${then.padEnd(24)} now: ${now.join(', ') || '(none)'} (${r.ranker}, ${r.ms} ms)${known.has(e.request.trim().toLowerCase()) ? '  [in corpus]' : ''}`,
    )
  }
  if (entries.length) {
    console.log('\ncorpus lines (fill in expect / forbid, then add to chat-corpus.ts):')
    for (const e of entries)
      if (!known.has(e.request.trim().toLowerCase()))
        console.log(`  { q: ${JSON.stringify(e.request)}, expect: [] },`)
  }
}
await llm.unload()
process.exit(0)
