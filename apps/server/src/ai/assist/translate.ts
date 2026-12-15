/**
 * Caption translation with the local LLM. The client sends the caption phrases (core
 * `captionPhrases`); each chunk of phrases is translated in one grammar-constrained call whose
 * schema has one numbered field per line. (A plain list let the model merge two short lines:
 * every later caption then sat on the wrong sentence.) So every phrase gets its own translation
 * and the client can lay the words back on the original timing (core `translatedWords`).
 */
import { LANGUAGES } from '@reelforge/core'
import { z } from 'zod'
import type { LlmPort } from '../llm/types.ts'

/** Phrases per model call (keeps prompts short and the output inside the token budget). */
export const TRANSLATE_CHUNK = 12

export interface TranslateResult {
  lines: string[]
  language: string
  model?: string
  tokensPerSecond?: number
  ms: number
}

export const TRANSLATE_SYSTEM =
  'You translate short-form video captions. Translate each numbered line on its own, keep the ' +
  'meaning, tone and slang natural for social media, keep numbers and names, keep it about as ' +
  'short as the original. Output only the translations, one per line number, without the numbers.'

export const translatePrompt = (lines: readonly string[], to: string, from?: string): string =>
  [
    `Translate${from && LANGUAGES[from] ? ` from ${LANGUAGES[from]}` : ''} into ${LANGUAGES[to] ?? to}.`,
    ...lines.map((l, i) => `${i + 1}. ${l}`),
  ].join('\n')

export const translateSchema = (n: number): object => ({
  type: 'object',
  properties: {
    lines: {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          `line${i + 1}`,
          { type: 'string', minLength: 1, maxLength: 240 },
        ]),
      ),
      required: Array.from({ length: n }, (_, i) => `line${i + 1}`),
      additionalProperties: false,
    },
  },
  required: ['lines'],
  additionalProperties: false,
})

const Answer = z.object({ lines: z.record(z.string(), z.string()) })

/** The model's lines for a chunk, in order (empty = keep the original). */
export const parseLines = (json: unknown, n: number): string[] => {
  const lines = Answer.parse(json).lines
  return Array.from({ length: n }, (_, i) =>
    (lines[`line${i + 1}`] ?? '').replace(/^\s*\d+[.)]\s+/, '').trim(),
  )
}

export interface TranslateInput {
  llm: LlmPort
  phrases: readonly string[]
  to: string
  from?: string
  signal?: AbortSignal
  onProgress?: (p: number) => void
}

export const translatePhrases = async (i: TranslateInput): Promise<TranslateResult> => {
  const started = performance.now()
  const out: string[] = []
  let tps = 0
  const chunks = Math.max(1, Math.ceil(i.phrases.length / TRANSLATE_CHUNK))
  for (let c = 0; c < chunks; c++) {
    const slice = i.phrases.slice(c * TRANSLATE_CHUNK, (c + 1) * TRANSLATE_CHUNK)
    if (!slice.length) break
    const chars = slice.reduce((n, l) => n + l.length, 0)
    const r = await i.llm.complete({
      system: TRANSLATE_SYSTEM,
      prompt: translatePrompt(slice, i.to, i.from),
      schema: translateSchema(slice.length),
      // ~1 token per 3 characters, doubled for scripts that tokenise worse, plus JSON.
      maxTokens: Math.min(4000, 60 + Math.ceil(chars / 3) * 2 + slice.length * 6),
      temperature: 0.2,
      ...(i.signal ? { signal: i.signal } : {}),
    })
    tps = r.tokensPerSecond
    out.push(...parseLines(r.json, slice.length))
    i.onProgress?.((c + 1) / chunks)
  }
  const info = await i.llm.info?.()
  return {
    lines: out,
    language: i.to,
    tokensPerSecond: tps,
    ...(info ? { model: info.model } : {}),
    ms: Math.round(performance.now() - started),
  }
}
