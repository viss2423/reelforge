import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import type { Asset } from '@reelforge/core'
import type { DataPaths } from '../contracts.ts'
import { withSession } from './onnx.ts'
import type { RgbFrame } from './reframe/frames.ts'

type Hint = NonNullable<Asset['sceneHint']>
export function sceneModel(paths: DataPaths) {
  const file = path.join(paths.models, 'scene', 'tinyclip-int8.onnx')
  return existsSync(file) ? file : undefined
}

// Fixed prompts encoded once with tokenizer.json at the pinned model revision.
// Each string is prefixed with "a photo of ". Zero is masked padding.
// Competing background prompts prevent forcing unrelated frames into an edit.
const prompts: readonly [Hint, number[]][] = [
  ['landscape', [49406, 320, 1125, 539, 320, 3965, 5727, 49407, 0, 0]], // a mountain landscape
  ['landscape', [49406, 320, 1125, 539, 320, 2117, 541, 27959, 49407, 0]], // a beach or coastline
  ['landscape', [49406, 320, 1125, 539, 320, 2553, 541, 16403, 49407, 0]], // a lake or waterfall
  ['landscape', [49406, 320, 1125, 539, 320, 4167, 4921, 49407, 0, 0]], // a forest trail
  ['city', [49406, 320, 1125, 539, 320, 1305, 14606, 49407, 0, 0]], // a city skyline
  ['city', [49406, 320, 1125, 539, 320, 4354, 2012, 537, 8866, 49407]], // a busy street and buildings
  ['food', [49406, 320, 1125, 539, 320, 5478, 541, 1559, 49407, 0]], // a meal or food
  ['food', [49406, 320, 1125, 539, 320, 3979, 541, 2453, 49407, 0]], // a drink or coffee
  ['pets', [49406, 320, 1125, 539, 320, 2368, 541, 1929, 49407, 0]], // a cat or dog
  ['sport', [49406, 320, 1125, 539, 320, 2054, 1063, 49407, 0, 0]], // a sports game
  ['sport', [49406, 320, 1125, 539, 320, 6773, 530, 320, 5222, 49407]], // a workout in a gym
  ['concert', [49406, 320, 1125, 539, 320, 3066, 541, 2240, 49407, 0]], // a concert or festival
  ['other', [49406, 320, 1125, 539, 320, 1771, 539, 1574, 49407, 0]], // a group of friends
  ['other', [49406, 320, 1125, 539, 320, 2660, 705, 5352, 49407, 0]], // a close up portrait
  ['other', [49406, 320, 1125, 539, 320, 1530, 22973, 49407, 0, 0]], // a room indoors
  ['other', [49406, 320, 1125, 539, 320, 4306, 525, 320, 2175, 49407]], // a product on a table
  ['other', [49406, 320, 1125, 539, 320, 12646, 541, 4160, 49407, 0]], // a screenshot or text
  ['other', [49406, 320, 1125, 539, 550, 10197, 7447, 49407, 0, 0]], // an abstract pattern
]
const ids = BigInt64Array.from(
  prompts.flatMap(([, row]) => row),
  (n) => BigInt(n),
)
const mask = ids.map((n) => (n === 0n ? 0n : 1n))
const shape = [prompts.length, ids.length / prompts.length]

/** Use broad grouped evidence. Scores are relative to the prompts, not calibrated probabilities. */
export function sceneVote(logits: ArrayLike<number>): Hint {
  if (logits.length !== prompts.length) return 'other'
  const peak = Math.max(...Array.from(logits))
  const scores = new Map<Hint, number>()
  let sum = 0
  prompts.forEach(([key], i) => {
    const weight = Math.exp(logits[i]! - peak)
    scores.set(key, (scores.get(key) ?? 0) + weight)
    sum += weight
  })
  const [best, next] = [...scores.entries()].sort((a, b) => b[1] - a[1])
  return best && best[1] >= 0.55 * sum && best[1] - (next?.[1] ?? 0) >= 0.2 * sum
    ? best[0]
    : 'other'
}

const side = 224
const mean = [0.48145466, 0.4578275, 0.40821073]
const std = [0.26862954, 0.26130258, 0.27577711]
/** Centre square in RGB, sampled from the thumbnail worker's decoded frame. */
export function scenePixels(frame: RgbFrame) {
  const { width, height, data } = frame
  const span = Math.min(width, height)
  const values = new Float32Array(3 * side * side)
  for (let y = 0; y < side; y++) {
    const row = Math.floor((height - span) / 2 + ((y + 0.5) * span) / side) * width
    for (let x = 0; x < side; x++) {
      const index = (row + Math.floor((width - span) / 2 + ((x + 0.5) * span) / side)) * 3
      for (let c = 0; c < 3; c++)
        values[c * side * side + y * side + x] = (data[index + c]! / 255 - mean[c]!) / std[c]!
    }
  }
  return values
}
export async function inferScene(file: string, frame: RgbFrame): Promise<Hint> {
  return withSession(file, { provider: 'cpu', threads: 2 }, async (s) => {
    const tensors = {
      input_ids: new ort.Tensor('int64', ids, shape),
      attention_mask: new ort.Tensor('int64', mask, shape),
      pixel_values: new ort.Tensor('float32', scenePixels(frame), [1, 3, side, side]),
    }
    try {
      const r = await s.run(tensors)
      try {
        const data = r.logits_per_image?.data
        if (!(data instanceof Float32Array)) throw new Error('Unexpected TinyCLIP output')
        return sceneVote(data)
      } finally {
        for (const t of Object.values(r)) t.dispose()
      }
    } finally {
      for (const t of Object.values(tensors)) t.dispose()
    }
  })
}
