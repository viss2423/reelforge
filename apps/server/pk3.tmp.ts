import * as ort from 'onnxruntime-node'
const d = 'C:/Users/visha/.reelforge/models/asr/parakeet-tdt-0.6b-v3-int8/'
for (const lvl of ['disabled', 'basic', 'all'] as const) {
  const t0 = performance.now()
  const s = await ort.InferenceSession.create(d + 'encoder-model.int8.onnx', { executionProviders: ['cpu'], graphOptimizationLevel: lvl, intraOpNumThreads: 8 })
  const t1 = performance.now()
  const feats = new ort.Tensor('float32', new Float32Array(128 * 750), [1, 128, 750])
  await s.run({ audio_signal: feats, length: new ort.Tensor('int64', BigInt64Array.from([750n]), [1]) })
  const t2 = performance.now()
  await s.run({ audio_signal: feats, length: new ort.Tensor('int64', BigInt64Array.from([750n]), [1]) })
  console.log(lvl, 'load', (t1 - t0).toFixed(0), 'run1', (t2 - t1).toFixed(0), 'run2', (performance.now() - t2).toFixed(0), 'ms (7.5 s audio)')
  await s.release()
}
