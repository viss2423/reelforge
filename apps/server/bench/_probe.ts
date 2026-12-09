import { parseChatRequest, chatModelReason, intentToRaw, parseEditRequest } from '@reelforge/core'
const qs = process.argv.slice(2).length
  ? process.argv.slice(2)
  : (await import('node:fs')).readFileSync(0, 'utf8').split('\n').filter((l) => l.trim())
for (const q of qs) {
  const k = parseChatRequest(q)
  console.log(
    JSON.stringify(q).padEnd(70),
    '→',
    k.map((i) => JSON.stringify(intentToRaw(i))).join(' ') || '(none)',
    '| reason:',
    chatModelReason(q, k) ?? '-',
    '| ask:',
    JSON.stringify(parseEditRequest(q)),
  )
}
