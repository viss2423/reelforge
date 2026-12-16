/**
 * Which device llama-server offloads to (`--device`), from the GPUs the installed build sees
 * (`llama-bench --list-devices` next to llama-server, probed once per binary and cached):
 * discrete GPU that holds the model → integrated GPU (shared memory) → CPU. The policy lives
 * in scripts/lib/hardware.ts, shared with the bootstrap's model choice.
 *
 * `REELFORGE_LLM_DEVICE`: `cpu` forces the CPU, `gpu` forces GPU offload with llama.cpp's own
 * device choice, a device name (`Vulkan1`) pins that device.
 */
import { readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  HOST_PROFILE_FILE,
  pickLlmDevice,
  probeLlamaDevices,
  probeNvidiaLoad,
  takenGpus,
  type GpuDevice,
  type LlmDevicePick,
  type NvidiaLoad,
  type SetupHostProfile,
} from '../../../../../scripts/lib/hardware.ts'
import type { LlmInstall } from './runtime.ts'

export type { GpuDevice, LlmDevicePick }

const probes = new Map<string, Promise<GpuDevice[] | undefined>>()

/** What the bootstrap saw (`<data>/host-profile.json`, two folders above the runtime). */
const profiledDevices = (server: string): GpuDevice[] | undefined => {
  try {
    const file = path.join(path.dirname(server), '..', '..', HOST_PROFILE_FILE)
    return (JSON.parse(readFileSync(file, 'utf8')) as SetupHostProfile).gpus ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The GPUs `server` can use (cached per binary; undefined when it does not run). A probe that
 * found none (the driver can be too busy to answer) is not remembered, and the devices seen
 * at installation stand in for it: the CPU is many times slower.
 */
export const llamaDevices = (server: string): Promise<GpuDevice[] | undefined> => {
  let p = probes.get(server)
  if (!p) {
    p = probeLlamaDevices(server).then((found) => {
      if (found?.length) return found
      probes.delete(server)
      return profiledDevices(server) ?? found
    })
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

/**
 * Where `install` runs: `--device` value plus the reason shown in Diagnostics. Asked before
 * every load: another program may hold the card now that was free an hour ago. `avoid`: the
 * devices the model just failed to load on.
 */
export const llmDeviceFor = async (
  install: LlmInstall,
  list: (server: string) => Promise<GpuDevice[] | undefined> = llamaDevices,
  totalRam = os.totalmem(),
  avoid: ReadonlySet<string> = new Set(),
  load: () => Promise<NvidiaLoad[]> = probeNvidiaLoad,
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
  const size = fileSize(install.model)
  const nvidia = devices?.some((d) => d.vendor === 'nvidia' && !d.integrated)
  const taken = takenGpus(devices ?? [], nvidia ? await load() : [], size)
  for (const id of avoid) taken.add(id)
  const pick = pickLlmDevice(devices, size, totalRam, taken)
  if (install.device === 'gpu' && pick.backend === 'cpu')
    return {
      device: undefined,
      backend: 'default',
      reason: `REELFORGE_LLM_DEVICE=gpu (${pick.reason})`,
    }
  return pick
}
