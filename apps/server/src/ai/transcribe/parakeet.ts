/**
 * NVIDIA Parakeet-TDT-0.6B-v3 (CC-BY-4.0) speech recognition on the CPU with onnxruntime:
 * 25 European languages, punctuation and casing, and word timings straight from the TDT
 * decoder (token frame + predicted duration, 80 ms frames) — no second timing pass.
 *
 *   <data>/models/asr/parakeet-tdt-0.6b-v3-int8/
 *     nemo128.onnx                  waveform → 128-bin log-mel features
 *     encoder-model.int8.onnx       FastConformer encoder (8× subsampling)
 *     decoder_joint-model.int8.onnx prediction network + joint (token + duration logits)
 *     vocab.txt                     SentencePiece pieces `<piece> <id>`, blank last
 *
 * Long audio is cut into ≤ 75 s windows at the quietest point near each boundary (the
 * encoder's attention is quadratic in length) and every window is decoded independently.
 * It runs on the CPU, so the iGPU stays free for the LLM loading at the same time.
 */
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import { withSession } from '../onnx.ts'
import type { RawWord } from './whisper-json.ts'

export const PARAKEET_DIR = 'parakeet-tdt-0.6b-v3-int8'
export const PARAKEET_ID = 'parakeet-tdt-0.6b-v3'

/** Languages Parakeet-TDT-0.6B-v3 was trained on (ISO 639-1). */
export const PARAKEET_LANGUAGES: ReadonlySet<string> = new Set([
  'bg',
  'hr',
  'cs',
  'da',
  'nl',
  'en',
  'et',
  'fi',
  'fr',
  'de',
  'el',
  'hu',
  'it',
  'lv',
  'lt',
  'mt',
  'pl',
  'pt',
  'ro',
  'sk',
  'sl',
  'es',
  'sv',
  'ru',
  'uk',
])

export const SAMPLE_RATE = 16_000
/** Encoder frame: 10 ms hop × 8 subsampling. */
export const FRAME_US = 80_000
/** Token/duration split of the joint output: durations 0…4 frames follow the vocabulary. */
const DURATIONS = [0, 1, 2, 3, 4]
/** Safety cap on tokens emitted without advancing a frame. */
const MAX_TOKENS_PER_STEP = 10
/** Prediction-network LSTM state: 2 layers × 640. */
const STATE_SIZE = 2 * 640
/** Window length bounds for chunked decoding (seconds). */
export const CHUNK_MAX_S = 75
const CHUNK_SEARCH_S = 15
/** The encoder takes seconds to load: keep the sessions for consecutive clips (≈1 GB RAM). */
export const PARAKEET_IDLE_MS = 10 * 60_000

export interface ParakeetModel {
  dir: string
  preprocessor: string
  encoder: string
  decoder: string
  vocab: string
}

/** Where the model lies once it is installed. */
export const parakeetFiles = (modelsDir: string): ParakeetModel => {
  const dir = path.join(modelsDir, 'asr', PARAKEET_DIR)
  return {
    dir,
    preprocessor: path.join(dir, 'nemo128.onnx'),
    encoder: path.join(dir, 'encoder-model.int8.onnx'),
    decoder: path.join(dir, 'decoder_joint-model.int8.onnx'),
    vocab: path.join(dir, 'vocab.txt'),
  }
}

/** The installed model, or undefined. */
export const findParakeet = (modelsDir: string): ParakeetModel | undefined => {
  const m = parakeetFiles(modelsDir)
  return [m.preprocessor, m.encoder, m.decoder, m.vocab].every((f) => existsSync(f)) ? m : undefined
}

/** `vocab.txt` → piece by id; `blank` is the `<blk>` id (the last one). */
export const parseVocab = (text: string): { pieces: string[]; blank: number } => {
  const pieces: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.*) (\d+)$/.exec(line)
    if (m) pieces[Number(m[2])] = m[1]!
  }
  const blank = pieces.indexOf('<blk>')
  return { pieces, blank: blank >= 0 ? blank : pieces.length - 1 }
}

export interface TdtToken {
  id: number
  /** Encoder frame index the token was emitted at. */
  frame: number
  /** Predicted duration in frames (0 = another token on the same frame). */
  duration: number
  /** Softmax probability of the chosen token. */
  prob: number
}

/** One decoder+joint evaluation: logits for (token…, duration…) and the next LSTM state. */
export type JointStep = (
  frame: number,
  prevToken: number,
  state: Float32Array[],
) => Promise<{ logits: Float32Array; state: Float32Array[] }>

const argmax = (a: Float32Array, from: number, to: number): number => {
  let best = from
  for (let i = from + 1; i < to; i++) if (a[i]! > a[best]!) best = i
  return best
}

const softmaxAt = (a: Float32Array, to: number, at: number): number => {
  let max = -Infinity
  for (let i = 0; i < to; i++) if (a[i]! > max) max = a[i]!
  let sum = 0
  for (let i = 0; i < to; i++) sum += Math.exp(a[i]! - max)
  return Math.exp(a[at]! - max) / sum
}

/**
 * Greedy TDT decoding over `frames` encoder frames: emit the arg-max token (keeping the
 * state only for non-blank tokens) and jump ahead by the arg-max duration.
 */
export const tdtGreedy = async (
  frames: number,
  vocabSize: number,
  blank: number,
  step: JointStep,
  signal?: AbortSignal,
): Promise<TdtToken[]> => {
  const out: TdtToken[] = []
  let state: Float32Array[] = [new Float32Array(STATE_SIZE), new Float32Array(STATE_SIZE)]
  let prev = blank
  let t = 0
  let emitted = 0
  while (t < frames) {
    signal?.throwIfAborted()
    const r = await step(t, prev, state)
    const token = argmax(r.logits, 0, vocabSize)
    const d = DURATIONS[argmax(r.logits, vocabSize, vocabSize + DURATIONS.length) - vocabSize]!
    if (token !== blank) {
      state = r.state
      prev = token
      out.push({ id: token, frame: t, duration: d, prob: softmaxAt(r.logits, vocabSize, token) })
      emitted++
    }
    if (d > 0) {
      t += d
      emitted = 0
    } else if (token === blank || emitted >= MAX_TOKENS_PER_STEP) {
      t++
      emitted = 0
    }
  }
  return out
}

const SPECIAL = /^<.*>$/

/**
 * SentencePiece tokens → words with times. A piece starting with `▁` opens a word; a word
 * starts at its first token's frame and ends where its last token's duration ends (at least
 * one frame). Times are offset by `offsetUs` (the window start).
 */
export const tokensToWords = (
  tokens: readonly TdtToken[],
  pieces: readonly string[],
  offsetUs = 0,
): RawWord[] => {
  const words: RawWord[] = []
  let cur: { text: string; start: number; end: number; probs: number[] } | undefined
  const flush = (): void => {
    if (cur && cur.text.trim()) {
      words.push({
        text: cur.text.trim(),
        start: cur.start,
        end: Math.max(cur.end, cur.start + FRAME_US / 2),
        // Mean token probability (like whisper's word confidence); the minimum is too harsh
        // for words spelled in several pieces and made refine.ts drop real words.
        confidence: cur.probs.reduce((s, x) => s + x, 0) / cur.probs.length,
      })
    }
    cur = undefined
  }
  // A bare "▁" piece (digits are spelled one piece per digit) means the next piece opens a word.
  let pendingSpace = false
  for (const tk of tokens) {
    const piece = pieces[tk.id] ?? ''
    if (!piece || SPECIAL.test(piece)) continue
    if (piece === '▁') {
      pendingSpace = true
      continue
    }
    const start = offsetUs + tk.frame * FRAME_US
    const end = offsetUs + (tk.frame + Math.max(1, tk.duration)) * FRAME_US
    const opens = piece.startsWith('▁') || pendingSpace
    pendingSpace = false
    const text = piece.replace(/▁/g, ' ')
    // Punctuation-only pieces attach to the previous word even after a word boundary.
    if (opens && /\p{L}|\p{N}/u.test(text)) {
      flush()
      cur = { text: text.trim(), start, end, probs: [tk.prob] }
    } else if (cur) {
      cur.text += text.trim() ? text : ''
      cur.end = end
      cur.probs.push(tk.prob)
    } else {
      cur = { text: text.trim(), start, end, probs: [tk.prob] }
    }
  }
  flush()
  return words
}

/**
 * Window boundaries (sample indices) of at most `maxS` seconds, each cut at the quietest
 * 20 ms of the `searchS` seconds before the limit.
 */
export const chunkBounds = (
  samples: Float32Array,
  sampleRate = SAMPLE_RATE,
  maxS = CHUNK_MAX_S,
  searchS = CHUNK_SEARCH_S,
): Array<[number, number]> => {
  const n = samples.length
  const max = Math.round(maxS * sampleRate)
  const win = Math.round(0.02 * sampleRate)
  const out: Array<[number, number]> = []
  let start = 0
  while (n - start > max) {
    const hi = start + max
    const lo = Math.max(start + win, hi - Math.round(searchS * sampleRate))
    let best = hi
    let bestE = Infinity
    for (let i = lo; i + win <= hi; i += win) {
      let e = 0
      for (let j = i; j < i + win; j++) e += samples[j]! * samples[j]!
      if (e < bestE) {
        bestE = e
        best = i + (win >> 1)
      }
    }
    out.push([start, best])
    start = best
  }
  if (n > start) out.push([start, n])
  return out
}

let vocabCache: { file: string; v: ReturnType<typeof parseVocab> } | undefined
const vocabOf = (file: string): ReturnType<typeof parseVocab> => {
  if (vocabCache?.file !== file) vocabCache = { file, v: parseVocab(readFileSync(file, 'utf8')) }
  return vocabCache.v
}

export interface ParakeetOptions {
  model: ParakeetModel
  /** Mono 16 kHz float samples. */
  samples: Float32Array
  signal?: AbortSignal
  onProgress?: (f: number) => void
  /** Intra-op threads for the encoder (default: physical cores). */
  threads?: number
}

/** Loads the three sessions ahead of use (Auto Edit start, AI panel opened). */
export const warmParakeet = async (model: ParakeetModel, threads?: number): Promise<void> => {
  const t = threads ?? Math.max(1, Math.floor(os.availableParallelism() / 2))
  await Promise.all([
    withSession(
      model.preprocessor,
      { provider: 'cpu', threads: 2, idleMs: PARAKEET_IDLE_MS },
      async () => undefined,
    ),
    withSession(
      model.encoder,
      { provider: 'cpu', threads: t, idleMs: PARAKEET_IDLE_MS },
      async () => undefined,
    ),
    withSession(
      model.decoder,
      { provider: 'cpu', threads: 1, idleMs: PARAKEET_IDLE_MS },
      async () => undefined,
    ),
  ])
}

/** Transcribes mono 16 kHz audio into time-ordered words. */
export const transcribeParakeet = async (o: ParakeetOptions): Promise<RawWord[]> => {
  const { pieces, blank } = vocabOf(o.model.vocab)
  const vocabSize = blank + 1
  const threads = o.threads ?? Math.max(1, Math.floor(os.availableParallelism() / 2))
  const windows = chunkBounds(o.samples)
  const total = o.samples.length || 1
  const words: RawWord[] = []
  for (const [a, b] of windows) {
    o.signal?.throwIfAborted()
    const wave = o.samples.subarray(a, b)
    const feats = await withSession(
      o.model.preprocessor,
      { provider: 'cpu', threads: 2, idleMs: PARAKEET_IDLE_MS },
      (s) =>
        s.run({
          waveforms: new ort.Tensor('float32', wave, [1, wave.length]),
          waveforms_lens: new ort.Tensor('int64', BigInt64Array.from([BigInt(wave.length)]), [1]),
        }),
    )
    const enc = await withSession(
      o.model.encoder,
      { provider: 'cpu', threads, idleMs: PARAKEET_IDLE_MS },
      (s) => s.run({ audio_signal: feats.features!, length: feats.features_lens! }),
    )
    const encOut = enc.outputs!
    const [, dim, frames] = encOut.dims as [number, number, number]
    const valid = Math.min(frames, Number((enc.encoded_lengths!.data as BigInt64Array)[0]))
    const data = encOut.data as Float32Array
    const frame = new Float32Array(dim)
    const tokens = await withSession(
      o.model.decoder,
      { provider: 'cpu', threads: 1, idleMs: PARAKEET_IDLE_MS },
      (s) =>
        tdtGreedy(
          valid,
          vocabSize,
          blank,
          async (t, prev, state) => {
            for (let d = 0; d < dim; d++) frame[d] = data[d * frames + t]!
            const r = await s.run({
              encoder_outputs: new ort.Tensor('float32', frame, [1, dim, 1]),
              targets: new ort.Tensor('int32', Int32Array.from([prev]), [1, 1]),
              target_length: new ort.Tensor('int32', Int32Array.from([1]), [1]),
              input_states_1: new ort.Tensor('float32', state[0]!, [2, 1, 640]),
              input_states_2: new ort.Tensor('float32', state[1]!, [2, 1, 640]),
            })
            return {
              logits: r.outputs!.data as Float32Array,
              state: [
                r.output_states_1!.data as Float32Array,
                r.output_states_2!.data as Float32Array,
              ],
            }
          },
          o.signal,
        ),
    )
    words.push(...tokensToWords(tokens, pieces, Math.round((a * 1_000_000) / SAMPLE_RATE)))
    o.onProgress?.(b / total)
  }
  return words
}
