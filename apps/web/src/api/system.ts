/**
 * `/api/system` payload → what the Settings screen shows. Kept apart from schemas.ts (whose
 * zod schemas are development-only) so production code can use it without pulling zod
 * into the entry chunk.
 */
import type { SystemInfo, SystemWire } from './schemas.ts'

/** `ggml-large-v3-turbo-q5_0.bin` → `large-v3-turbo-q5_0`. */
const modelName = (file: string): string => file.replace(/^ggml-/, '').replace(/\.bin$/, '')

/** Flattens the server's `/api/system` payload into what the UI shows. */
export const toSystemInfo = (w: SystemWire): SystemInfo => {
  const t = w.toolchain
  const ts = w.tailscale?.running ? w.tailscale : undefined
  return {
    version: w.version,
    ...(w.hostname !== undefined && { hostname: w.hostname }),
    ...(w.platform !== undefined && { platform: w.platform }),
    ...(w.cpu && { cpu: w.cpu }),
    ...(w.memory && { memory: w.memory }),
    ...(w.disk && { disk: w.disk }),
    ...(w.gpu && { gpu: w.gpu }),
    ...(w.host && { host: w.host }),
    ...(t?.ffmpegVersion !== undefined && { ffmpegVersion: t.ffmpegVersion }),
    ...(t?.hwEncoders && { hwEncoders: t.hwEncoders }),
    ...(t?.swEncoders && { swEncoders: t.swEncoders }),
    ...(t && {
      whisper: { installed: !!t.whisper, models: (t.whisperModels ?? []).map(modelName) },
    }),
    ...(t?.llm && { llm: t.llm }),
    ...(t?.asr && { parakeet: t.asr.parakeet }),
    ...(t?.models && { aiModels: t.models }),
    ...(w.urls && { urls: w.urls }),
    ...(ts && {
      tailscale: {
        ...(ts.dnsName !== undefined && { hostname: ts.dnsName }),
        ...(ts.ips?.[0] !== undefined && { ip: ts.ips[0] }),
      },
    }),
  }
}
