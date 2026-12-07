/** Host/system information for the Settings screen. */
import { statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { llmStatus, warmLlm } from '../../ai/llm/index.ts'
import { findDfnModel } from '../../ai/denoise/infer.ts'
import { findShotModel } from '../../ai/shots/transnet.ts'
import { findParakeet, warmParakeet } from '../../ai/transcribe/parakeet.ts'
import { buildHostProfile, describeGpu } from '../../host.ts'
import { activeHwDecode, hwDecodeDisabled } from '../../media/hwdecode.ts'
import type { AppDeps } from '../deps.ts'

export const systemRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  app.get('/api/system', async () => {
    const { tools, paths, queue, packs } = deps
    const [disk, tailscale, host] = await Promise.all([
      statfs(paths.root).then(
        (s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }),
        () => null,
      ),
      deps.tailscale?.() ?? Promise.resolve(null),
      buildHostProfile({
        paths,
        tools,
        gpuEncodeConcurrency: queue.stats()['gpu-encode'].limit,
      }).catch((err: unknown) => {
        deps.log.warn({ err }, 'host profile failed')
        return null
      }),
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
   * start): the LLM on the iGPU and the Parakeet sessions on the CPU, in the background. A
   * GPU-heavy job holding the iGPU makes the LLM part a no-op. Answers at once.
   */
  app.post('/api/ai/warm', async () => {
    const { paths, log } = deps
    const pk = findParakeet(paths.models)
    const llm = llmStatus(paths).installed
    if (llm) {
      void warmLlm(paths, log).catch((err: unknown) => log.warn({ err }, 'LLM warm-up failed'))
    }
    if (pk) {
      void warmParakeet(pk).catch((err: unknown) => log.warn({ err }, 'Parakeet warm-up failed'))
    }
    return { llm, parakeet: pk !== undefined }
  })
}
