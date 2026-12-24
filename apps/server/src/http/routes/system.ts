/** Host/system information for the Settings screen. */
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { warmDirector } from '../../ai/assist/director.ts'
import { llmStatus, sharedLlm, warmLlm } from '../../ai/llm/index.ts'
import { findDfnModel } from '../../ai/denoise/infer.ts'
import { findShotModel } from '../../ai/shots/transnet.ts'
import { findParakeet, warmParakeet } from '../../ai/transcribe/parakeet.ts'
import { buildHostProfile, describeGpu } from '../../host.ts'
import { activeHwDecode, hwDecodeDisabled } from '../../media/hwdecode.ts'
import type { AppDeps } from '../deps.ts'

const WarmBody = z.object({
  speech: z.boolean().default(false),
  chat: z.boolean().default(false),
})

/** `ask`, answered from its last result when there is one (renewed when older than `ms`). */
export const recent = <T>(ask: () => Promise<T>, ms = 15_000): (() => Promise<T>) => {
  let last: { value: T; at: number } | undefined
  let asking: Promise<T> | undefined
  const renew = () =>
    (asking ??= ask()
      .then((value) => {
        last = { value, at: Date.now() }
        return value
      })
      .finally(() => {
        asking = undefined
      }))
  return async () => {
    if (!last) return renew()
    if (Date.now() - last.at > ms) void renew().catch(() => undefined)
    return last.value
  }
}

export const systemRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  // Both run other programs, which takes seconds on a busy computer: the last answer is given
  // at once and renewed behind it.
  const tailscaleNow = recent(() => deps.tailscale?.() ?? Promise.resolve(null))
  const hostNow = recent(() =>
    buildHostProfile({
      paths: deps.paths,
      tools: deps.tools,
      gpuEncodeConcurrency: deps.queue.stats()['gpu-encode'].limit,
    }).catch((err: unknown) => {
      deps.log.warn({ err }, 'host profile failed')
      return null
    }),
  )

  app.get('/api/system', async () => {
    const { tools, paths, queue, packs } = deps
    const [disk, tailscale, host] = await Promise.all([
      statfs(paths.root).then(
        (s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }),
        () => null,
      ),
      tailscaleNow(),
      hostNow(),
    ])
    const cpus = os.cpus()
    return {
      version: deps.version,
      build: deps.build ?? null,
      webBuild: deps.webBuild?.() ?? null,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      uptime: Math.round(process.uptime()),
      cpu: { model: cpus[0]?.model.trim() ?? 'unknown', threads: tools.cpuThreads },
      memory: { total: os.totalmem(), free: os.freemem(), rss: process.memoryUsage.rss() },
      gpu: host?.gpus?.length ? host.gpus.map(describeGpu).join(' · ') : null,
      // What runs where on this machine, and why (Settings → Diagnostics → Host profile).
      host,
      disk,
      toolchain: {
        ffmpeg: tools.ffmpeg,
        ffmpegVersion: tools.ffmpegVersion,
        hwEncoders: tools.hwEncoders,
        swEncoders: tools.swEncoders ?? null,
        hwDecode: activeHwDecode(tools.hwDecode) ?? null,
        hwDecodeNote: hwDecodeDisabled() ?? tools.hwDecodeNote ?? null,
        whisper: tools.whisper ?? null,
        whisperModels: tools.whisperModels.map((m) => path.basename(m)),
        llm: llmStatus(paths),
        asr: { parakeet: findParakeet(paths.models) !== undefined },
        // Optional CPU/iGPU models: TransNetV2 shot cuts, DeepFilterNet3 Clean voice.
        models: {
          shots: findShotModel(paths) !== undefined,
          cleanVoice: findDfnModel(paths) !== undefined,
        },
      },
      jobs: { kinds: queue.kinds, classes: queue.stats() },
      packs: { version: packs.version ?? null, source: packs.snapshot.source },
      urls: deps.urls(),
      tailscale,
    }
  })

  /**
   * Loads the local AI models ahead of use (the editor's AI panel opened, Auto Edit about to
   * start): the LLM on the iGPU and, when there is `speech` to come (a video was picked), the
   * Parakeet sessions on the CPU, in the background. A
   * GPU-heavy job holding the iGPU makes the LLM part a no-op. Answers at once.
   */
  app.post('/api/ai/warm', async (req) => {
    const { speech, chat } = WarmBody.parse(req.body ?? {})
    const { paths, log } = deps
    const pk = findParakeet(paths.models)
    const llm = llmStatus(paths).installed
    if (llm) {
      const ready = warmLlm(paths, log)
      const read = async () => {
        if ((await ready) && chat) await warmDirector(sharedLlm(paths, log))
      }
      void read().catch((err: unknown) => log.warn({ err }, 'LLM warm-up failed'))
    }
    if (pk && speech) {
      void warmParakeet(pk).catch((err: unknown) => log.warn({ err }, 'Parakeet warm-up failed'))
    }
    return { llm, parakeet: pk !== undefined }
  })
}
