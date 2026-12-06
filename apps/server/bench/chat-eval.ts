/**
 * Reel-chat understanding through the real local model: every request of the shared corpus
 * (packages/core/test/chat-corpus.ts) through `planChat`, scored against what a correct
 * reading must and must not contain. Also scores the old routing (keywords whenever any
 * keyword matched, the model only for the rest) on the same model, for comparison.
 *
 *   node apps/server/bench/chat-eval.ts
 *
 * Env: DATA (default ~/.reelforge), SERVER + MODEL (override discovery), REPS (default 1).
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { intentToRaw, parseChatRequest, type ChatIntent } from '@reelforge/core'
import { planChat, type ChatContext } from '../src/ai/assist/chat.ts'
import { createLlm } from '../src/ai/llm/port.ts'
import { findLlmInstall, hasMtpHead, type LlmInstall } from '../src/ai/llm/runtime.ts'
import { CHAT_CORPUS, type ChatCase } from '../../../packages/core/test/chat-corpus.ts'

const env = process.env
const data = env.DATA ?? path.join(os.homedir(), '.reelforge')
const found = findLlmInstall({ bin: path.join(data, 'bin'), models: path.join(data, 'models') })
const server = env.SERVER ?? found?.server
const model = env.MODEL ?? found?.model
if (!server || !model || !existsSync(server) || !existsSync(model)) {
  console.error('no runtime/model (set DATA or SERVER + MODEL)')
  process.exit(1)
}
const install: LlmInstall = { server, model, device: 'auto', mtp: hasMtpHead(model) }
const tmp = path.join(os.tmpdir(), `rf-chat-eval-${process.pid}`)
const llm = createLlm({
  paths: { bin: tmp, models: tmp, tmp },
  install: () => install,
  idleMs: 600_000,
  name: `chat-eval-${process.pid}`,
})

const context: ChatContext = { duration: 32e6, clips: 6, hasCaptions: true, hasMusic: true }
const names = (intents: readonly ChatIntent[]) => intents.map((i) => String(intentToRaw(i).intent))
const correct = (c: ChatCase, got: string[]) =>
  c.expect.every((e) => got.includes(e)) &&
  !(c.forbid ?? []).some((f) => got.includes(f)) &&
  (c.expect.length > 0 || got.length === 0 || (c.forbid ?? []).length > 0)

let ok = 0
let okOld = 0
const ms: number[] = []
for (const c of CHAT_CORPUS) {
  // oxlint-disable-next-line no-await-in-loop
  const r = await planChat({ request: c.q, context, llm })
  const got = names(r.intents)
  const keywords = parseChatRequest(c.q)
  // Old routing: any keyword hit answered alone.
  const old = keywords.length ? names(keywords) : got
  const pass = correct(c, got)
  const passOld = correct(c, old)
  ok += Number(pass)
  okOld += Number(passOld)
  if (r.ranker === 'llm') ms.push(r.ms)
  console.log(
    `${pass ? 'ok ' : 'BAD'} ${passOld ? 'ok ' : 'BAD'} ${r.ranker.padEnd(8)} ${String(r.ms).padStart(5)} ms  ${JSON.stringify(c.q).padEnd(50)} → ${got.join(', ') || '(none)'}`,
  )
}
ms.sort((a, b) => a - b)
console.log(
  JSON.stringify({
    model: path.basename(model),
    correct: `${ok}/${CHAT_CORPUS.length}`,
    oldRouting: `${okOld}/${CHAT_CORPUS.length}`,
    modelCalls: ms.length,
    medianMs: ms[Math.floor(ms.length / 2)] ?? 0,
  }),
)
await llm.unload()
process.exit(0)
