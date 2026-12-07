/**
 * Which device llama-server offloads to (`--device`), from the GPUs the installed build sees
 * (`llama-bench --list-devices` next to llama-server, probed once per binary and cached):
 * discrete GPU that holds the model → integrated GPU (shared memory) → CPU. The policy lives
 * in scripts/lib/hardware.ts, shared with the bootstrap's model choice.
 *
 * `REELFORGE_LLM_DEVICE`: `cpu` forces the CPU, `gpu` forces GPU offload with llama.cpp's own
 * device choice, a device name (`Vulkan1`) pins that device.
 */
import { statSync } from 'node:fs'
import os from 'node:os'
import {
  pickLlmDevice,
  probeLlamaDevices,
  type GpuDevice,
  type LlmDevicePick,
} from '../../../../../scripts/lib/hardware.ts'
import type { LlmInstall } from './runtime.ts'

export type { GpuDevice, LlmDevicePick }

const probes = new Map<string, Promise<GpuDevice[] | undefined>>()

/** The GPUs `server` can use (cached per binary; undefined when it does not run). */
export const llamaDevices = (server: string): Promise<GpuDevice[] | undefined> => {
  let p = probes.get(server)
  if (!p) {
    p = probeLlamaDevices(server)
    probes.set(server, p)
  }
  return p
}

/** Forget cached device lists (tests; a driver update needs a restart anyway). */
export const clearDeviceCache = (): void => probes.clear()

const fileSize = (p: string): number => {
  try {
    return statSync(p).size
  } catch {
    return 0
  }
}

/** Where `install` runs: `--device` value plus the reason shown in Diagnostics. */
export const llmDeviceFor = async (
  install: LlmInstall,
  list: (server: string) => Promise<GpuDevice[] | undefined> = llamaDevices,
  totalRam = os.totalmem(),
): Promise<LlmDevicePick> => {
  if (install.device === 'cpu')
    return { device: 'none', backend: 'cpu', reason: 'REELFORGE_LLM_DEVICE=cpu' }
  const devices = await list(install.server)
  if (install.gpuDevice) {
    const gpu = devices?.find((d) => d.id.toLowerCase() === install.gpuDevice?.toLowerCase())
    return {
      device: gpu?.id ?? install.gpuDevice,
      backend: 'gpu',
      reason: `REELFORGE_LLM_DEVICE=${install.gpuDevice}`,
      ...(gpu ? { gpu } : {}),
    }
  }
  const pick = pickLlmDevice(devices, fileSize(install.model), totalRam)
  if (install.device === 'gpu' && pick.backend === 'cpu')
    return {
      device: undefined,
      backend: 'default',
      reason: `REELFORGE_LLM_DEVICE=gpu (${pick.reason})`,
    }
  return pick
}
