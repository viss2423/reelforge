/**
 * `cover` job: renders the project's cover frame (with its title) through the export
 * pipeline — the same compiler, LUTs, effects and libass text as the video — at 1080×1920,
 * then writes `<root>/covers/<projectId>.jpg` and a 360-px `.thumb.jpg` for the projects
 * grid. Atomic: files are written next to the target and renamed.
 */
import { mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { ExportSettings, coverTime, frameDuration, withCover } from '@reelforge/core'
import type { JobContext } from '../contracts.ts'
import { coverFile } from '../paths.ts'
import { runFfmpeg } from './ffmpeg.ts'
import { defaultDeps, renderProject, type RenderDeps } from './pipeline.ts'

export interface CoverPayload {
  projectId: string
}

export interface CoverResult {
  projectId: string
  /** Cover time used (µs). */
  t: number
  file: string
  /** Changes on every render (cache buster for clients). */
  version: number
  ms: number
}

const jpeg = (ctx: JobContext, input: string, output: string, width: number, q: number) =>
  runFfmpeg({
    bin: ctx.tools.ffmpeg,
    args: [
      '-hide_banner',
      '-nostdin',
      '-y',
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:-2:flags=lanczos`,
      '-q:v',
      String(q),
      '-f',
      'image2',
      output,
    ],
    signal: ctx.signal,
  })

export async function runCover(
  ctx: JobContext<CoverPayload>,
  deps: RenderDeps = defaultDeps,
): Promise<CoverResult> {
  const started = performance.now()
  const id = ctx.payload?.projectId
  if (typeof id !== 'string') throw new Error('invalid payload — projectId required')
  const loaded = ctx.store.getProject(id)
  if (!loaded) throw new Error(`project ${id} not found`)
  const t = Math.round(coverTime(loaded))
  const frame = frameDuration(loaded.settings.fps)
  const project = withCover(loaded, loaded.cover, Math.ceil(frame * 2))
  const clip = path.join(ctx.paths.tmp, `cover-${ctx.job.id}.mp4`)
  const out = coverFile(ctx.paths, id)
  const thumb = coverFile(ctx.paths, id, true)
  await mkdir(path.dirname(out), { recursive: true })
  try {
    await renderProject(
      ctx,
      {
        project,
        settings: ExportSettings.parse({
          quality: 'high',
          normalizeLoudness: false,
          range: { start: t, end: Math.round(t + frame) },
        }),
        output: clip,
        size: { width: 1080, height: 1920 },
        preview: true,
      },
      deps,
    )
    ctx.progress(0.95, 'Saving the cover')
    await Promise.all([
      jpeg(ctx, clip, `${out}.part`, 1080, 2),
      jpeg(ctx, clip, `${thumb}.part`, 360, 4),
    ])
    await rename(`${out}.part`, out)
    await rename(`${thumb}.part`, thumb)
  } finally {
    await rm(clip, { force: true }).catch(() => undefined)
    await rm(`${out}.part`, { force: true }).catch(() => undefined)
    await rm(`${thumb}.part`, { force: true }).catch(() => undefined)
  }
  ctx.progress(1, 'Cover ready')
  return {
    projectId: id,
    t,
    file: out,
    version: Date.now(),
    ms: Math.round(performance.now() - started),
  }
}
