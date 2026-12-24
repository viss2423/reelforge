/**
 * Encodes the descriptions of src/ai/pictureWords.ts and writes src/ai/pictureVectors.ts:
 *   node bench/picture-words.ts <text_model.onnx> <tokenizer.json> <vision_model.onnx> <photos>
 * Models: onnx-community/siglip2-base-patch16-224-ONNX at the revision in ai-models.ts. The
 * photos (any broad set, here 162 from Open Images) only say how alike an ordinary photo is to
 * each description; nothing of them is kept.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import { look } from '../src/ai/pictureRead.ts'
import { ALL_PROMPTS } from '../src/ai/pictureWords.ts'
import { decodeFrame } from '../src/ai/subject.ts'
import { findFfmpeg } from './ffmpeg.ts'

const [textModel, tokenizerFile, visionModel, photos] = process.argv.slice(2)
if (!textModel || !tokenizerFile || !visionModel || !photos)
  throw new Error('usage: picture-words.ts <text model> <tokenizer> <vision model> <photos>')

const { vocab, merges } = (
  JSON.parse(readFileSync(tokenizerFile, 'utf8')) as {
    model: { vocab: Record<string, number>; merges: (string | [string, string])[] }
  }
).model
const rank = new Map(merges.map((m, i) => [typeof m === 'string' ? m : m.join(' '), i]))
/** Byte pair encoding: the best-ranked neighbours merge until none are left. */
const encode = (text: string, length = 64): number[] => {
  const parts = Array.from(text.toLowerCase().replaceAll(' ', '\u2581'))
  for (;;) {
    let at = -1
    let best = Infinity
    for (let i = 0; i + 1 < parts.length; i++) {
      const r = rank.get(`${parts[i]} ${parts[i + 1]}`) ?? Infinity
      if (r < best) [best, at] = [r, i]
    }
    if (at < 0) break
    parts.splice(at, 2, parts[at]! + parts[at + 1]!)
  }
  const ids = [...parts.map((p) => vocab[p] ?? 3), 1]
  return [...ids, ...Array<number>(length).fill(0)].slice(0, length)
}

const s = await ort.InferenceSession.create(textModel)
const texts: Float32Array[] = []
for (const p of ALL_PROMPTS) {
  const ids = BigInt64Array.from(encode(`a photo of ${p}`), BigInt)
  const out = await s.run({ input_ids: new ort.Tensor('int64', ids, [1, ids.length]) })
  const v = out.pooler_output!.data as Float32Array
  const norm = Math.hypot(...v)
  texts.push(v.map((x) => x / norm))
}
const dim = texts[0]!.length
// A byte per number.
const packed = new Int8Array(texts.length * dim)
const scale = 127 / texts.reduce((top, v) => Math.max(top, ...v.map(Math.abs)), 0)
texts.forEach((v, k) => v.forEach((x, i) => (packed[k * dim + i] = Math.round(x * scale))))

const seen: Float32Array[] = []
for (const f of readdirSync(photos).filter((n) => /\.(jpe?g|png)$/i.test(n)))
  for (let tries = 1; ; tries++)
    try {
      seen.push(await look(visionModel, await decodeFrame(findFfmpeg(), path.join(photos, f))))
      break
    } catch (err) {
      // A busy machine can keep a decode waiting past its time limit.
      if (tries === 4) throw err
    }
const stats = texts.map((_, k) => {
  const like = seen.map((v) => v.reduce((n, x, i) => n + x * packed[k * dim + i]!, 0) / scale)
  const usual = like.reduce((a, b) => a + b, 0) / like.length
  const spread = Math.sqrt(like.reduce((a, b) => a + (b - usual) ** 2, 0) / like.length)
  return [Number(usual.toFixed(4)), Number(spread.toFixed(4))]
})
writeFileSync(
  new URL('../src/ai/pictureVectors.ts', import.meta.url),
  `/** Written by bench/picture-words.ts from pictureWords.ts: do not edit. */
export const PICTURE_DIM = ${dim}
/** What the bytes were multiplied with. */
export const PICTURE_SCALE = ${scale.toFixed(4)}
/** Per description: its likeness to an ordinary photo, and how much that varies. */
export const PICTURE_STATS: readonly (readonly [number, number])[] = ${JSON.stringify(stats)}
/** Unit vectors of the descriptions, one byte per number, base64. */
export const PICTURE_VECTORS =
  '${Buffer.from(packed.buffer).toString('base64')}'
`,
)
console.log(`${texts.length} descriptions, ${seen.length} photos`)
process.exit(0)
