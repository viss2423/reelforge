/**
 * What a photo shows, in plain words ("cat", "pizza"), from the D-FINE object detector that
 * auto-reframe already installs (80 everyday COCO classes, CPU). The hook writer is told, so
 * the words on a photo reel are about its photos.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import type { DataPaths } from '../contracts.ts'
import { PHOTO_THREADS, withSession } from './onnx.ts'
import type { RgbFrame } from './reframe/frames.ts'
import { decodeDetr, preprocessDetr, SALIENT_CLASSES, type Detection } from './reframe/objects.ts'

export const objectModel = (paths: DataPaths): string | undefined => {
  const file = path.join(paths.models, 'objects', 'dfine_s_coco.onnx')
  return existsSync(file) ? file : undefined
}

/** Network input size of the installed model. */
const SIZE = 640
/** Stricter than framing: a wrong word on the reel is worse than none. */
const MIN_SCORE = 0.6
/** Things smaller than this share of the photo are not what it is about. */
const MIN_AREA = 0.015
const MAX_LABELS = 4

/** COCO-80 class names, in model order. */
export const COCO: readonly string[] =
  'person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,stop sign,parking meter,bench,bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,backpack,umbrella,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,dining table,toilet,tv,laptop,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,book,clock,vase,scissors,teddy bear,hair drier,toothbrush'.split(
    ',',
  )

/** Furniture and fittings say where a photo was taken at best, never what it is about. */
const BACKGROUND = new Set(
  'traffic light,fire hydrant,stop sign,parking meter,bench,tie,bottle,fork,knife,spoon,bowl,chair,couch,bed,dining table,toilet,tv,mouse,remote,keyboard,cell phone,microwave,oven,toaster,sink,refrigerator,clock,vase,scissors,hair drier,toothbrush,handbag,backpack'.split(
    ',',
  ),
)

/** Detections → names, the biggest first; several of a kind are plural-safe ("2 cats"). Pure. */
export const labelsOf = (dets: readonly Detection[], width: number, height: number): string[] => {
  const area = width * height
  const byName = new Map<string, { n: number; size: number }>()
  for (const d of dets) {
    const name = COCO[d.label]
    const size = (d.w * d.h) / area
    if (!name || d.score < MIN_SCORE || size < MIN_AREA || BACKGROUND.has(name)) continue
    const e = byName.get(name) ?? { n: 0, size: 0 }
    byName.set(name, { n: e.n + 1, size: Math.max(e.size, size) })
  }
  return [...byName]
    .toSorted((a, b) => b[1].size - a[1].size)
    .slice(0, MAX_LABELS)
    .map(([name, e]) => (e.n > 1 ? `${e.n} ${name === 'person' ? 'people' : `${name}s`}` : name))
}

/** The clearest animal or vehicle: what a photo without faces is framed on. Pure. */
export const mainThing = (
  dets: readonly Detection[],
  width: number,
  height: number,
): Detection | undefined =>
  dets
    .filter(
      (d) =>
        SALIENT_CLASSES.has(d.label) &&
        d.score >= MIN_SCORE &&
        (d.w * d.h) / (width * height) >= MIN_AREA,
    )
    .toSorted((a, b) => b.w * b.h * b.score - a.w * a.h * a.score)[0]

/** Everything the detector finds in a frame. */
export const detectThings = (
  model: string,
  frame: RgbFrame,
  size: number = SIZE,
  minScore: number = MIN_SCORE,
): Promise<Detection[]> =>
  withSession(model, { provider: 'cpu', threads: PHOTO_THREADS, spin: false }, async (s) => {
    const input = new Float32Array(3 * size * size)
    preprocessDetr(frame.data, frame.width, frame.height, size, input)
    const r = await s.run({
      pixel_values: new ort.Tensor('float32', input, [1, 3, size, size]),
    })
    try {
      return decodeDetr(
        r.logits?.data as Float32Array,
        r.pred_boxes?.data as Float32Array,
        80,
        frame.width,
        frame.height,
        minScore,
      )
    } finally {
      for (const t of Object.values(r)) t.dispose()
    }
  })
