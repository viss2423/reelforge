/**
 * Gate for wall-clock budget tests (`*.perf.test.ts`).
 *
 * Their budgets are tuned for a real machine (the owner's laptop) and catch algorithmic or
 * I/O regressions there. On shared CI runners the same code runs anywhere from 2× to 30×
 * slower for reasons unrelated to it (noisy neighbours, Defender scanning temp files on
 * Windows images: the 2000-job queue test took 31 s there and 0.6 s on the laptop), so a
 * budget failure says nothing. They therefore run strictly locally and are skipped, with
 * this reason printed, when `CI` is set — unless `RF_PERF=1` asks for them anyway.
 */
export const perfSkipReason = (env: NodeJS.ProcessEnv = process.env): string | false =>
  !!env.CI &&
  env.CI !== 'false' &&
  env.RF_PERF !== '1' &&
  'timing budget skipped on CI (shared runners make wall-clock budgets noise); RF_PERF=1 runs it'
