/**
 * DeepFilterNet3 network runs: the three official graphs on onnxruntime's CPU provider (the
 * whole model is 2.2 M parameters; a 10 s block takes well under a second). Sessions come
 * from the shared pool, so a worker thread keeps them while it runs and drops them after.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import * as ort from 'onnxruntime-node'
import type { DataPaths } from '../../contracts.ts'
import { withSession } from '../onnx.ts'
import { DF_ORDER, NB_DF, NB_ERB, type DfnBatch, type DfnInfer, type DfnOutput } from './dfn.ts'

export const DFN_DIR = 'denoise/deepfilternet3'
export const DFN_FILES = ['enc.onnx', 'erb_dec.onnx', 'df_dec.onnx'] as const

export interface DfnModel {
  enc: string
  erbDec: string
  dfDec: string
}

/** Installed DeepFilterNet3 graphs (`models/denoise/deepfilternet3/`), or undefined. */
export const findDfnModel = (paths: Pick<DataPaths, 'models'>): DfnModel | undefined => {
  const dir = path.join(paths.models, DFN_DIR)
  const [enc, erbDec, dfDec] = DFN_FILES.map((f) => path.join(dir, f)) as [string, string, string]
  return [enc, erbDec, dfDec].every((f) => existsSync(f)) ? { enc, erbDec, dfDec } : undefined
}

const f32 = (t: ort.Tensor | undefined, name: string): ort.Tensor => {
  if (!t || !(t.data instanceof Float32Array)) throw new Error(`DeepFilterNet: missing ${name}`)
  return t
}

/**
 * Runs `fn` with an inference function bound to open sessions (CPU, `threads` intra-op
 * threads each; the three graphs run one after the other).
 */
export const withDfn = <T>(
  model: DfnModel,
  threads: number,
  fn: (infer: DfnInfer) => Promise<T>,
): Promise<T> => {
  const o = { provider: 'cpu' as const, threads }
  return withSession(model.enc, o, (enc) =>
    withSession(model.erbDec, o, (erbDec) =>
      withSession(model.dfDec, o, (dfDec) =>
        fn(async (b: DfnBatch): Promise<DfnOutput> => {
          const T = b.frames
          const e = await enc.run({
            feat_erb: new ort.Tensor('float32', b.erb, [1, 1, T, NB_ERB]),
            feat_spec: new ort.Tensor('float32', b.cplx, [1, 2, T, NB_DF]),
          })
          const emb = f32(e.emb, 'emb')
          const m = await erbDec.run({
            emb,
            e3: f32(e.e3, 'e3'),
            e2: f32(e.e2, 'e2'),
            e1: f32(e.e1, 'e1'),
            e0: f32(e.e0, 'e0'),
          })
          const d = await dfDec.run({ emb, c0: f32(e.c0, 'c0') })
          const gains = (f32(m.m, 'm').data as Float32Array).slice()
          const coefs = (f32(d.coefs, 'coefs').data as Float32Array).slice()
          for (const r of [e, m, d]) for (const t of Object.values(r)) t.dispose()
          if (gains.length !== T * NB_ERB || coefs.length !== T * NB_DF * DF_ORDER * 2)
            throw new Error('DeepFilterNet returned unexpected shapes')
          return { gains, coefs }
        }),
      ),
    ),
  )
}
