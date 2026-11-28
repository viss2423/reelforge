/**
 * Several shorts from one long video (Opus Clip style). The footage becomes the same
 * numbered segments highlights uses (sentences / shots); every run of consecutive segments
 * that fits the target length is a candidate clip, scored on its own (hook strength of the
 * opening, speech density and keywords, visual quality, ends on a full sentence or a call to
 * action). The best non-overlapping candidates win. With the local LLM, the model rates the
 * top candidates and writes each a title and a one-line reason; without it, the heuristic
 * score and the hook line are used.
 */
import type { Us } from '@reelforge/core'
import { z } from 'zod'
import type { LlmPort } from '../llm/types.ts'
import { buildSegments, isCta, type Segment, type SourceInput } from '../llm/segments.ts'

export interface Short {
  start: Us
  end: Us
  title: string
  /** 0..100 */
  score: number
  reason: string
  /** Opening line (speech) or shot description. */
  hook: string
}

export interface ShortsResult {
  assetId: string
  shorts: Short[]
  ranker: 'llm' | 'heuristic'
  candidates: number
  model?: string
  tokensPerSecond?: number
  ms: number
}

interface Candidate {
  id: number
  first: number
  last: number
  start: Us
  end: Us
  score: number
  hook: string
  text: string
}

/** Shortest acceptable clip as a share of the target, and the longest. */
const MIN_SHARE = 0.6
const MAX_SHARE = 1.35
/** Candidates the model sees. */
export const MAX_LLM_CANDIDATES = 12

const words = (t: string): string[] => t.split(/\s+/).filter(Boolean)

const hookScore = (s: Segment): number => {
  if (s.kind !== 'speech') return s.score
  const t = s.text.trim()
  let v = s.score
  if (t.endsWith('?')) v += 0.2
  if (/\d/.test(t)) v += 0.1
  if (/^(how|why|what|this|stop|here'?s|the (one|only|best|worst)|never|you)/i.test(t)) v += 0.15
  if (words(t).length > 18) v -= 0.15
  return v
}

/** All runs of consecutive same-asset segments that fit [MIN_SHARE, MAX_SHARE] × target. */
export const candidateWindows = (segs: readonly Segment[], target: Us): Candidate[] => {
  const out: Candidate[] = []
  for (let i = 0; i < segs.length; i++) {
    const first = segs[i]!
    if (first.weak) continue
    let sum = 0
    let n = 0
    for (let j = i; j < segs.length; j++) {
      const s = segs[j]!
      if (s.assetId !== first.assetId) break
      // A long gap means the footage jumped; a clip should play continuously.
      if (j > i && s.start - segs[j - 1]!.end > 4_000_000) break
      sum += s.score
      n++
      const span = s.end - first.start
      if (span > target * MAX_SHARE) break
      if (span < target * MIN_SHARE) continue
      const last = s
      const fit = 1 - Math.abs(span - target) / target
      const score =
        0.45 * (sum / n) +
        0.3 * Math.min(1, hookScore(first)) +
        0.15 * fit +
        (isCta(last) || /[.!?]$/.test(last.text.trim()) ? 0.1 : 0)
      out.push({
        id: out.length,
        first: i,
        last: j,
        start: first.start,
        end: last.end,
        score,
        hook: first.text,
        text: segs
          .slice(i, j + 1)
          .map((x) => x.text)
          .join(' '),
      })
    }
  }
  return out
}

/** Best non-overlapping candidates, highest score first. */
export const pickShorts = (cands: readonly Candidate[], count: number): Candidate[] => {
  const picked: Candidate[] = []
  for (const c of cands.toSorted((a, b) => b.score - a.score)) {
    if (picked.some((p) => c.start < p.end && p.start < c.end)) continue
    picked.push(c)
    if (picked.length >= count) break
  }
  return picked
}

const shortTitle = (hook: string): string => {
  const w = words(hook.replace(/^\[|\]$/g, ''))
  const t = w.slice(0, 7).join(' ')
  return w.length > 7 ? `${t}…` : t || 'Short'
}

export const SHORTS_SYSTEM =
  'You are a short-form video editor. Each numbered candidate is a continuous clip cut from a ' +
  'long video. Pick the clips most likely to go viral on their own as Reels/TikToks (strong ' +
  'hook in the first seconds, a complete idea, a payoff). Rate each pick 1-10, give it a catchy ' +
  'title of at most 7 words in the video language, and a reason of at most 12 words.'

export const shortsPrompt = (cands: readonly Candidate[]): string =>
  cands
    .map((c) => {
      const text = c.text.length > 360 ? `${c.text.slice(0, 359)}…` : c.text
      return `#${c.id} (${((c.end - c.start) / 1e6).toFixed(0)} s) ${text}`
    })
    .join('\n')

export const shortsSchema = (ids: readonly number[], count: number): object => ({
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      minItems: 1,
      maxItems: count,
      items: {
        type: 'object',
        properties: {
          id: { type: 'integer', enum: [...ids] },
          rating: { type: 'integer', minimum: 1, maximum: 10 },
          title: { type: 'string', minLength: 1, maxLength: 60 },
          reason: { type: 'string', minLength: 1, maxLength: 90 },
        },
        required: ['id', 'rating', 'title', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['picks'],
  additionalProperties: false,
})

const Picks = z.object({
  picks: z.array(
    z.object({ id: z.number().int(), rating: z.number(), title: z.string(), reason: z.string() }),
  ),
})

const reasonFor = (c: Candidate, segs: readonly Segment[]): string => {
  const first = segs[c.first]!
  const last = segs[c.last]!
  if (first.kind !== 'speech') return 'Strong visuals from start to finish'
  if (isCta(last)) return 'Strong opening line, ends on a call to action'
  if (first.text.trim().endsWith('?')) return 'Opens with a question'
  return 'Strong opening line and dense speech'
}

export interface ShortsInput {
  source: SourceInput
  target: Us
  count: number
  llm?: LlmPort
  signal?: AbortSignal
}

export const computeShorts = async (i: ShortsInput): Promise<ShortsResult> => {
  const started = performance.now()
  const segs = buildSegments([i.source])
  const cands = candidateWindows(segs, i.target)
  if (!cands.length)
    throw new Error('This video is too short to cut several shorts of that length from')
  const heuristic = pickShorts(cands, i.count)
  const toShort = (
    c: Candidate,
    extra?: { title: string; reason: string; rating: number },
  ): Short => ({
    start: c.start,
    end: c.end,
    hook: c.hook,
    title: extra?.title.trim() || shortTitle(c.hook),
    reason: extra?.reason.trim() || reasonFor(c, segs),
    score: Math.round(
      extra
        ? 0.6 * extra.rating * 10 + 0.4 * Math.min(100, c.score * 100)
        : Math.min(100, c.score * 100),
    ),
  })
  const base = {
    assetId: i.source.assetId,
    candidates: cands.length,
  }
  if (i.llm && (await i.llm.available())) {
    // The model chooses among the strongest non-overlapping-ish candidates.
    const pool = pickShorts(cands, MAX_LLM_CANDIDATES)
      .toSorted((a, b) => a.start - b.start)
      .map((c, id) => ({ ...c, id }))
    const r = await i.llm.complete({
      system: SHORTS_SYSTEM,
      prompt: shortsPrompt(pool),
      schema: shortsSchema(
        pool.map((c) => c.id),
        Math.min(i.count, pool.length),
      ),
      maxTokens: 60 + i.count * 60,
      temperature: 0.3,
      ...(i.signal ? { signal: i.signal } : {}),
    })
    const seen = new Set<number>()
    const shorts: Short[] = []
    for (const p of Picks.parse(r.json).picks) {
      const c = pool[p.id]
      if (!c || seen.has(p.id)) continue
      if (shorts.some((s) => c.start < s.end && s.start < c.end)) continue
      seen.add(p.id)
      shorts.push(
        toShort(c, {
          title: p.title,
          reason: p.reason,
          rating: Math.min(10, Math.max(1, p.rating)),
        }),
      )
    }
    // Top up with heuristic picks when the model chose fewer than asked.
    for (const c of heuristic) {
      if (shorts.length >= i.count) break
      if (shorts.some((s) => c.start < s.end && s.start < c.end)) continue
      shorts.push(toShort(c))
    }
    const info = await i.llm.info?.()
    return {
      ...base,
      shorts: shorts.toSorted((a, b) => b.score - a.score),
      ranker: 'llm',
      tokensPerSecond: r.tokensPerSecond,
      ...(info ? { model: info.model } : {}),
      ms: Math.round(performance.now() - started),
    }
  }
  return {
    ...base,
    shorts: heuristic.map((c) => toShort(c)),
    ranker: 'heuristic',
    ms: Math.round(performance.now() - started),
  }
}
