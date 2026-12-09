import { chatNeedsModel, chatModelReason, intentToRaw, parseChatRequest } from '@reelforge/core'
import {
  CHAT_CORPUS,
  chatCaseCorrect,
  chatRequestFor,
} from '../../../packages/core/test/chat-corpus.ts'
import { CHAT_CORPUS_HARD } from '../../../packages/core/test/chat-corpus-hard.ts'

const only = process.env.CAT
for (const c of [...CHAT_CORPUS.map((c) => ({ ...c, category: 'plain' })), ...CHAT_CORPUS_HARD]) {
  if (only && c.category !== only) continue
  const q = chatRequestFor(c)
  const k = parseChatRequest(q)
  const names = k.map((i) => String(intentToRaw(i).intent))
  const model = chatNeedsModel(q, k)
  const ok = chatCaseCorrect(c, names)
  if (process.env.ALL || (!model && !ok) || (model && process.env.MODEL))
    console.log(
      `${model ? 'MODEL' : ok ? 'ok   ' : 'WRONG'} ${c.category.padEnd(10)} ${JSON.stringify(q).padEnd(60)} → ${names.join(', ') || '(none)'} ${model ? `[${chatModelReason(q, k)}]` : ''}`,
    )
}
