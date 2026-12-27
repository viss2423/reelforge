/**
 * Local LLM module: runtime discovery and argv, the llama-server lifecycle (lazy start, GPU →
 * CPU fallback, idle unload, serialised requests) against a fake child process + fake HTTP,
 * prompt/schema building and answer parsing for highlights, copywriter and emphasis, and
 * the jobs with a fake LlmPort.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import type { Word } from '@reelforge/core'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  cleanHashtags,
  cleanHook,
  condense,
  copyPrompt,
  COPY_SCHEMA,
  MIN_HASHTAGS,
  parseCopy,
  topUpHashtags,
} from '../../src/ai/llm/copywriter.ts'
import {
  chaptersPrompt,
  isEmoji,
  mapKeywords,
  parseChapters,
  sentenceStarts,
} from '../../src/ai/llm/emphasis.ts'
import {
  buildVariants,
  fitToTarget,
  heuristicRanking,
  highlightsPrompt,
  highlightsSchema,
  parseRanking,
  promptSegments,
  trimSegment,
  computeHighlights,
  type Ranking,
} from '../../src/ai/llm/highlights.ts'
import { createLlmJobs } from '../../src/ai/llm/jobs.ts'
import { GpuLock } from '../../src/ai/gpu.ts'
import {
  COMPACT_JSON_HINT,
  chatBody,
  compactJsonEnabled,
  createLlm,
  createMutex,
  parseJsonOutput,
  systemPrompt,
} from '../../src/ai/llm/port.ts'
import {
  DEFAULT_TUNING,
  findLlamaServer,
  findLlmInstall,
  findSmallLlmInstall,
  generationThreads,
  hasMtpHead,
  LLAMA_SERVER_EXE,
  llamaServerArgs,
  llmServerDirs,
  mtpSibling,
  pickModel,
} from '../../src/ai/llm/runtime.ts'
import {
  buildSegments,
  describeVisual,
  isSpeechSource,
  scoreSpeech,
  sentences,
  type Segment,
  type SourceInput,
} from '../../src/ai/llm/segments.ts'
import * as visual from '../../src/ai/llm/visual.ts'
import { spriteStats } from '../../src/ai/llm/visual.ts'
import {
  LlmUnavailableError,
  waitForModel,
  type LlmPort,
  type LlmRequest,
} from '../../src/ai/llm/types.ts'
import { EVAL_SET, toWords } from './fixtures/llm-transcripts.ts'
import { makeAsset, makeContext, makePaths, makeTempDir, MemoryStore } from './helpers.ts'

const SEC = 1_000_000
const tmp = makeTempDir('llm')
afterAll(() => tmp.cleanup())

const w = (text: string, start: number, end: number, extra: Partial<Word> = {}): Word => ({
  text,
  start,
  end,
  confidence: 0.9,
  filler: false,
  emphasis: false,
  ...extra,
})

/* ------------------------------------------------------------------ runtime */

describe('runtime', () => {
  it('picks the configured model, else the preference order, ignoring projectors', () => {
    const files = [
      'mmproj-F16.gguf',
      'gemma-4-E4B-it-Q4_K_M.gguf',
      'Qwen3.5-4B-Q4_K_M.gguf',
      'x.txt',
    ]
    expect(pickModel(files)).toBe('Qwen3.5-4B-Q4_K_M.gguf')
    expect(pickModel(files, 'gemma-4-E4B-it-Q4_K_M.gguf')).toBe('gemma-4-E4B-it-Q4_K_M.gguf')
    expect(pickModel(files, 'gone.gguf', 'gemma-4-E4B-it-Q4_K_M.gguf')).toBe(
      'gemma-4-E4B-it-Q4_K_M.gguf',
    )
    expect(pickModel(['mmproj-F16.gguf'])).toBeUndefined()
    expect(pickModel(['b.gguf', 'a.gguf'])).toBe('a.gguf')
  })

  it('finds the install from the data dir and honours env overrides', () => {
    const root = path.join(tmp.dir, 'data')
    const paths = { bin: path.join(root, 'bin'), models: path.join(root, 'models') }
    expect(findLlmInstall(paths, {})).toBeUndefined()
    mkdirSync(path.join(paths.bin, 'llm'), { recursive: true })
    writeFileSync(path.join(paths.bin, 'llm', LLAMA_SERVER_EXE), '')
    expect(findLlmInstall(paths, {})).toBeUndefined() // no model yet
    mkdirSync(path.join(paths.models, 'llm'), { recursive: true })
    writeFileSync(path.join(paths.models, 'llm', 'Qwen3.5-2B-Q4_K_M.gguf'), '')
    writeFileSync(path.join(paths.models, 'llm', 'Qwen3.5-4B-Q4_K_M.gguf'), '')
    expect(path.basename(findLlmInstall(paths, {})!.model)).toBe('Qwen3.5-4B-Q4_K_M.gguf')
    writeFileSync(
      path.join(paths.models, 'llm', 'default.json'),
      JSON.stringify({ model: 'Qwen3.5-2B-Q4_K_M.gguf' }),
    )
    const i = findLlmInstall(paths, { REELFORGE_LLM_DEVICE: 'cpu' })!
    expect(path.basename(i.model)).toBe('Qwen3.5-2B-Q4_K_M.gguf')
    expect(i.device).toBe('cpu')
  })

  it('builds a loopback, single-slot, reasoning-off argv for GPU and CPU', () => {
    const base = { model: 'm.gguf', port: 1234, apiKey: 'k', threads: 8, ctx: 8192 }
    const gpu = llamaServerArgs({ ...base, gpu: true })
    expect(gpu).toEqual(
      expect.arrayContaining(['--host', '127.0.0.1', '--port', '1234', '--api-key', 'k']),
    )
    expect(gpu.join(' ')).toContain('--parallel 1')
    expect(gpu.join(' ')).toContain('--reasoning off')
    expect(gpu.join(' ')).toContain('--n-gpu-layers 999')
    const cpu = llamaServerArgs({ ...base, gpu: false }).join(' ')
    expect(cpu).toContain('--n-gpu-layers 0')
    expect(cpu).toContain('--device none')
    expect(generationThreads(16)).toBe(8)
    expect(generationThreads(1)).toBe(1)
    // A chosen GPU is named; without a choice llama.cpp picks (no --device).
    expect(llamaServerArgs({ ...base, gpu: true, device: 'Vulkan1' }).join(' ')).toContain(
      '--device Vulkan1',
    )
    expect(gpu).not.toContain('--device')
  })

  it('reads REELFORGE_LLM_DEVICE: cpu, gpu or a pinned device name', () => {
    const root = path.join(tmp.dir, 'dev-env')
    const paths = { bin: path.join(root, 'bin'), models: path.join(root, 'models') }
    mkdirSync(path.join(paths.bin, 'llm'), { recursive: true })
    writeFileSync(path.join(paths.bin, 'llm', LLAMA_SERVER_EXE), '')
    mkdirSync(path.join(paths.models, 'llm'), { recursive: true })
    writeFileSync(path.join(paths.models, 'llm', 'Qwen3.5-4B-Q4_K_M.gguf'), '')
    expect(findLlmInstall(paths, {})).toMatchObject({ device: 'auto' })
    expect(findLlmInstall(paths, {})?.gpuDevice).toBeUndefined()
    expect(findLlmInstall(paths, { REELFORGE_LLM_DEVICE: 'cpu' })?.device).toBe('cpu')
    expect(findLlmInstall(paths, { REELFORGE_LLM_DEVICE: 'gpu' })?.device).toBe('gpu')
    expect(findLlmInstall(paths, { REELFORGE_LLM_DEVICE: 'Vulkan1' })).toMatchObject({
      device: 'gpu',
      gpuDevice: 'Vulkan1',
    })
    expect(findLlmInstall(paths, { REELFORGE_LLM_DEVICE: 'bogus' })?.device).toBe('auto')
  })

  it('tunes the GPU instance: flash attention on, q8_0 KV, prompt cache, MTP when asked', () => {
    const base = { model: 'm.gguf', port: 1, apiKey: 'k', threads: 8, ctx: 8192 }
    const plain = llamaServerArgs({ ...base, gpu: true }).join(' ')
    expect(plain).toContain('--flash-attn on')
    expect(plain).toContain('--cache-type-k q8_0 --cache-type-v q8_0')
    expect(plain).toContain(`--cache-ram ${DEFAULT_TUNING.cacheRamMiB}`)
    expect(plain).not.toContain('--spec-type')
    const mtp = llamaServerArgs({ ...base, gpu: true, mtp: true }).join(' ')
    expect(mtp).toContain(`--spec-type draft-mtp --spec-draft-n-max ${DEFAULT_TUNING.mtpDraft}`)
    // MTP is single-slot only; a draft length of 0 turns it off.
    const multi = llamaServerArgs({ ...base, gpu: true, mtp: true, tuning: { parallel: 3 } })
    expect(multi.join(' ')).toContain('--parallel 3')
    expect(multi).not.toContain('draft-mtp')
    const off = llamaServerArgs({ ...base, gpu: true, mtp: true, tuning: { mtpDraft: 0 } })
    expect(off).not.toContain('draft-mtp')
    // The CPU keeps an f16 cache (no forced flash attention there).
    const cpu = llamaServerArgs({ ...base, gpu: false, tuning: { kvType: 'q8_0' } }).join(' ')
    expect(cpu).toContain('--cache-type-k f16')
    expect(cpu).not.toContain('--flash-attn')
  })

  it('prefers the newest versioned runtime folder, then the legacy one', () => {
    const root = path.join(tmp.dir, 'rt')
    const paths = { bin: path.join(root, 'bin'), models: path.join(root, 'models') }
    expect(llmServerDirs(paths)).toEqual([path.join(paths.bin, 'llm')])
    for (const d of ['llm', 'llm-b12588', 'llm-b12830', 'llm-bogus']) {
      mkdirSync(path.join(paths.bin, d), { recursive: true })
    }
    expect(llmServerDirs(paths)).toEqual(
      ['llm-b12830', 'llm-b12588', 'llm'].map((d) => path.join(paths.bin, d)),
    )
    expect(findLlamaServer(paths, {})).toBeUndefined()
    writeFileSync(path.join(paths.bin, 'llm', LLAMA_SERVER_EXE), '')
    expect(findLlamaServer(paths, {})).toBe(path.join(paths.bin, 'llm', LLAMA_SERVER_EXE))
    writeFileSync(path.join(paths.bin, 'llm-b12830', LLAMA_SERVER_EXE), '')
    expect(findLlamaServer(paths, {})).toBe(path.join(paths.bin, 'llm-b12830', LLAMA_SERVER_EXE))
    const other = path.join(paths.bin, 'llm', LLAMA_SERVER_EXE)
    expect(findLlamaServer(paths, { REELFORGE_LLM_SERVER: other })).toBe(other)
  })

  it('upgrades a configured model to its MTP sibling and turns speculation on', () => {
    expect(hasMtpHead('Qwen3.5-4B-MTP-Q4_K_M.gguf')).toBe(true)
    expect(hasMtpHead('Qwen3.5-4B-Q4_K_M.gguf')).toBe(false)
    const files = ['Qwen3.5-4B-Q4_K_M.gguf', 'Qwen3.5-4B-MTP-Q4_K_M.gguf', 'Qwen3.5-2B-Q4_K_M.gguf']
    expect(mtpSibling('Qwen3.5-4B-Q4_K_M.gguf', files)).toBe('Qwen3.5-4B-MTP-Q4_K_M.gguf')
    expect(mtpSibling('Qwen3.5-2B-Q4_K_M.gguf', files)).toBeUndefined()
    expect(pickModel(files)).toBe('Qwen3.5-4B-MTP-Q4_K_M.gguf')
    expect(pickModel(files, 'Qwen3.5-4B-Q4_K_M.gguf')).toBe('Qwen3.5-4B-MTP-Q4_K_M.gguf')
    expect(pickModel(files, 'Qwen3.5-2B-Q4_K_M.gguf')).toBe('Qwen3.5-2B-Q4_K_M.gguf')

    const root = path.join(tmp.dir, 'mtp')
    const paths = { bin: path.join(root, 'bin'), models: path.join(root, 'models') }
    mkdirSync(path.join(paths.bin, 'llm-b12830'), { recursive: true })
    writeFileSync(path.join(paths.bin, 'llm-b12830', LLAMA_SERVER_EXE), '')
    const dir = path.join(paths.models, 'llm')
    mkdirSync(dir, { recursive: true })
    for (const f of files) writeFileSync(path.join(dir, f), '')
    writeFileSync(
      path.join(dir, 'default.json'),
      JSON.stringify({ model: 'Qwen3.5-4B-Q4_K_M.gguf' }),
    )
    const i = findLlmInstall(paths, {})!
    expect(path.basename(i.model)).toBe('Qwen3.5-4B-MTP-Q4_K_M.gguf')
    expect(i.mtp).toBe(true)
    const off = findLlmInstall(paths, { REELFORGE_LLM_SPEC: 'off' })!
    expect(path.basename(off.model)).toBe('Qwen3.5-4B-Q4_K_M.gguf')
    expect(off.mtp).toBe(false)
    writeFileSync(
      path.join(dir, 'default.json'),
      JSON.stringify({ model: 'Qwen3.5-4B-Q4_K_M.gguf', auto: false }),
    )
    expect(findLlmInstall(paths, {})).toMatchObject({ model: off.model, mtp: false })
    // The small model is a separate, opt-in install.
    expect(findSmallLlmInstall(paths, {})).toBeUndefined()
    const small = findSmallLlmInstall(paths, { REELFORGE_LLM_SMALL: 'on' })!
    expect(path.basename(small.model)).toBe('Qwen3.5-2B-Q4_K_M.gguf')
  })
})

/* ------------------------------------------------------------------ port + lifecycle */

interface FakeChild extends EventEmitter {
  pid: undefined
  exitCode: number | null
  signalCode: null
  stderr: PassThrough
  kill: () => boolean
}

/** A fake llama-server: a child that "listens" on the port in its argv until killed. */
const fakeRuntime = (
  opts: {
    failGpu?: boolean
    failMtp?: boolean
    delayMs?: number
    crashes?: number
    /** Time the model takes to load. */
    loadMs?: number
  } = {},
) => {
  let crashes = opts.crashes ?? 0
  const live = new Map<number, FakeChild>()
  const spawned: string[][] = []
  const born = new Map<number, number>()
  const requests: Array<{ url: string; body?: unknown }> = []
  let active = 0
  let maxActive = 0
  const spawnServer = (_exe: string, args: string[]): ChildProcess => {
    spawned.push(args)
    const port = Number(args[args.indexOf('--port') + 1])
    born.set(port, performance.now())
    const child = Object.assign(new EventEmitter(), {
      pid: undefined,
      exitCode: null as number | null,
      signalCode: null,
      stderr: new PassThrough(),
      kill: () => {
        child.exitCode = 1
        live.delete(port)
        child.emit('exit', 1)
        return true
      },
    }) as FakeChild
    const gpu = args.includes('999')
    if ((gpu && opts.failGpu) || (opts.failMtp && args.includes('draft-mtp'))) {
      setTimeout(() => {
        child.stderr.write('ggml_vulkan: error: out of memory\n')
        child.exitCode = 1
        child.emit('exit', 1)
      }, 5)
    } else live.set(port, child)
    return child as unknown as ChildProcess
  }
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const port = Number(new URL(url).port)
    if (!live.has(port)) throw new Error('ECONNREFUSED')
    if (url.endsWith('/health'))
      return performance.now() - (born.get(port) ?? 0) < (opts.loadMs ?? 0)
        ? new Response('{"status":"loading model"}', { status: 503 })
        : new Response('{"status":"ok"}', { status: 200 })
    const body = JSON.parse(init?.body as string) as Record<string, unknown>
    requests.push({ url, body })
    if (crashes > 0) {
      // The server dies mid-request: the socket resets, then the process exits.
      crashes--
      const child = live.get(port)!
      live.delete(port)
      setTimeout(() => {
        child.stderr.write('ggml_vulkan: Device memory allocation failed\n')
        child.exitCode = 3
        child.emit('exit', 3)
      }, 1)
      throw new TypeError('fetch failed', { cause: new Error('read ECONNRESET') })
    }
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise((r) => setTimeout(r, opts.delayMs ?? 5))
    active--
    const schema = (body.response_format as { json_schema?: unknown } | undefined)?.json_schema
    return Response.json({
      choices: [{ message: { content: schema ? '{"ok":true}' : 'hello' }, finish_reason: 'stop' }],
      timings: {
        prompt_n: 20,
        prompt_per_second: 150.04,
        predicted_n: 5,
        predicted_per_second: 12.34,
      },
    })
  }) as typeof fetch
  const killServer = (c: ChildProcess) => void c.kill()
  return {
    spawnServer,
    killServer,
    fetchImpl,
    spawned,
    requests,
    live,
    get maxActive() {
      return maxActive
    },
  }
}

const install = { server: 'llama-server', model: 'm.gguf', device: 'auto' as const }
const llmPaths = () => ({ bin: tmp.dir, models: tmp.dir, tmp: path.join(tmp.dir, 'run') })

describe('createLlm', () => {
  it('reports unavailable without an install and throws a clear error', async () => {
    const llm = createLlm({ paths: llmPaths(), install: () => undefined })
    expect(await llm.available()).toBe(false)
    await expect(llm.complete({ prompt: 'x' })).rejects.toBeInstanceOf(LlmUnavailableError)
    expect(await llm.info()).toBeUndefined()
  })

  it('starts lazily, constrains output with the schema and reports speed', async () => {
    const rt = fakeRuntime()
    const llm = createLlm({ paths: llmPaths(), install, ...rt, idleMs: 60_000 })
    expect(await llm.available()).toBe(true)
    expect(rt.spawned).toHaveLength(0)
    const r = await llm.complete({ system: 's', prompt: 'p', schema: { type: 'object' } })
    expect(r).toMatchObject({ text: '{"ok":true}', json: { ok: true }, tokensPerSecond: 12.3 })
    expect(r.promptTokensPerSecond).toBe(150)
    const body = rt.requests[0]!.body as Record<string, unknown>
    expect(body.messages).toEqual([
      { role: 'system', content: `s\n${COMPACT_JSON_HINT}` },
      { role: 'user', content: 'p' },
    ])
    expect(body.response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { schema: { type: 'object' } },
    })
    // Second request reuses the loaded model.
    await llm.complete({ prompt: 'again' })
    expect(rt.spawned).toHaveLength(1)
    expect(await llm.info()).toMatchObject({ model: 'm.gguf', backend: 'vulkan', loaded: true })
    await llm.unload()
    expect(rt.live.size).toBe(0)
  })

  it('serialises concurrent requests (one slot)', async () => {
    const rt = fakeRuntime({ delayMs: 20 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    await Promise.all([1, 2, 3, 4].map((i) => llm.complete({ prompt: String(i) })))
    expect(rt.maxActive).toBe(1)
    expect(
      rt.requests.map(
        (r) => (r.body as { messages: Array<{ content: string }> }).messages[0]!.content,
      ),
    ).toEqual(['1', '2', '3', '4'])
    await llm.unload()
  })

  it('falls back to the CPU when the GPU instance dies during load', async () => {
    const rt = fakeRuntime({ failGpu: true })
    const log = {
      info: vi.fn<(o: unknown) => void>(),
      warn: vi.fn<(o: unknown) => void>(),
      error: vi.fn<(o: unknown) => void>(),
      debug: vi.fn<(o: unknown) => void>(),
    }
    const llm = createLlm({ paths: llmPaths(), install, ...rt, log })
    await llm.complete({ prompt: 'x' })
    expect(rt.spawned).toHaveLength(2)
    expect(rt.spawned[1]).toContain('none')
    expect(log.warn).toHaveBeenCalled()
    expect((await llm.info())?.backend).toBe('cpu')
    await llm.unload()
  })

  it('offloads to the device the host pick names (iGPU-only AMD host)', async () => {
    const rt = fakeRuntime()
    const picks: string[] = []
    const llm = createLlm({
      paths: llmPaths(),
      install,
      ...rt,
      pickDevice: async (i) => {
        picks.push(i.model)
        return { device: 'Vulkan0', backend: 'gpu', reason: 'integrated GPU (shared memory)' }
      },
    })
    await llm.complete({ prompt: 'x' })
    expect(picks).toEqual(['m.gguf'])
    const args = rt.spawned[0]!.join(' ')
    expect(args).toContain('--n-gpu-layers 999')
    expect(args).toContain('--device Vulkan0')
    await llm.unload()
  })

  it('starts on the CPU when no GPU can hold the model, and from an iGPU failure', async () => {
    const cpu = fakeRuntime()
    const llm = createLlm({
      paths: llmPaths(),
      install,
      ...cpu,
      pickDevice: async () => ({ device: 'none', backend: 'cpu', reason: 'no GPU found' }),
    })
    await llm.complete({ prompt: 'x' })
    expect(cpu.spawned).toHaveLength(1)
    expect(cpu.spawned[0]!.join(' ')).toContain('--n-gpu-layers 0 --device none')
    expect((await llm.info())?.backend).toBe('cpu')
    await llm.unload()

    // The iGPU was chosen but its instance dies (driver, memory): CPU, as before.
    const failing = fakeRuntime({ failGpu: true })
    const llm2 = createLlm({
      paths: llmPaths(),
      install,
      ...failing,
      pickDevice: async () => ({ device: 'Vulkan1', backend: 'gpu', reason: 'integrated GPU' }),
    })
    await llm2.complete({ prompt: 'x' })
    expect(failing.spawned).toHaveLength(2)
    expect(failing.spawned[0]!.join(' ')).toContain('--device Vulkan1')
    expect(failing.spawned[1]!.join(' ')).toContain('--device none')
    await llm2.unload()
  })

  it('tries the next GPU when one fails, and passes the failed one over', async () => {
    const rt = fakeRuntime()
    const spawnServer = (exe: string, args: string[]) => {
      const child = rt.spawnServer(exe, args)
      if (args.includes('Vulkan0'))
        setTimeout(() => {
          ;(child as unknown as { exitCode: number }).exitCode = 1
          child.kill()
        }, 0)
      return child
    }
    const avoided: string[][] = []
    const llm = createLlm({
      paths: llmPaths(),
      install,
      ...rt,
      spawnServer,
      idleMs: 20,
      pickDevice: async (_i, avoid) => {
        avoided.push([...avoid])
        return {
          device: avoid.has('Vulkan0') ? 'Vulkan1' : 'Vulkan0',
          backend: 'gpu',
          reason: 'test',
        }
      },
      fetchImpl: (async (input: string | URL, init?: RequestInit) => {
        await new Promise((r) => setTimeout(r, 5))
        return rt.fetchImpl(input, init)
      }) as typeof fetch,
    })
    await llm.complete({ prompt: 'x' })
    expect(rt.spawned.at(-1)!.join(' ')).toContain('--device Vulkan1')
    const loads = rt.spawned.length
    await vi.waitFor(async () => expect((await llm.info())?.loaded).toBe(false))
    await llm.complete({ prompt: 'y' })
    // The next load goes straight to the one that works.
    expect(rt.spawned).toHaveLength(loads + 1)
    expect(avoided.at(-1)).toEqual(['Vulkan0'])
    await llm.unload()
  })

  it('unloads after the idle timeout and reloads on the next request', async () => {
    const rt = fakeRuntime()
    const llm = createLlm({ paths: llmPaths(), install, ...rt, idleMs: 30 })
    await llm.complete({ prompt: 'x' })
    expect(rt.live.size).toBe(1)
    await vi.waitFor(() => expect(rt.live.size).toBe(0), { timeout: 2000 })
    expect((await llm.info())?.loaded).toBe(false)
    await llm.complete({ prompt: 'y' })
    expect(rt.spawned).toHaveLength(2)
    await llm.unload()
  })

  it('leaves ordinary memory sooner when it was only loaded ahead', async () => {
    const rt = fakeRuntime()
    const cpu = { device: 'none', backend: 'cpu' as const, reason: 'test' }
    const llm = createLlm({
      paths: llmPaths(),
      install,
      ...rt,
      idleMs: 30,
      sharedIdleMs: 60_000,
      pickDevice: () => Promise.resolve(cpu),
    })
    await llm.warm()
    expect(rt.live.size).toBe(1)
    await vi.waitFor(() => expect(rt.live.size).toBe(0), { timeout: 2000 })
    // After an answer the next question may follow.
    await llm.warm()
    await llm.complete({ prompt: 'x' })
    await new Promise((r) => setTimeout(r, 200))
    expect(rt.live.size).toBe(1)
    await llm.unload()
  })

  it('honours abort signals', async () => {
    const rt = fakeRuntime({ delayMs: 50 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    const ac = new AbortController()
    ac.abort()
    await expect(llm.complete({ prompt: 'x', signal: ac.signal })).rejects.toThrow(/abort/i)
    expect(rt.spawned).toHaveLength(0)
    await llm.unload()
  })

  it('keeps loading the model when the request that started it runs out of time', async () => {
    const rt = fakeRuntime({ loadMs: 400 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    await expect(
      llm.complete({ prompt: 'x', signal: AbortSignal.timeout(50) }),
    ).rejects.toBeDefined()
    expect(rt.live.size).toBe(1)
    // The next request joins the same load instead of starting over.
    expect((await llm.complete({ prompt: 'y' })).text).toBe('hello')
    expect(rt.spawned).toHaveLength(1)
    await llm.unload()
  })

  it('unloads a model nobody came back for, and stops a load on unload', async () => {
    const rt = fakeRuntime({ loadMs: 300 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt, idleMs: 30 })
    await llm.complete({ prompt: 'x', signal: AbortSignal.timeout(20) }).catch(() => undefined)
    expect(rt.live.size).toBe(1)
    await vi.waitFor(() => expect(rt.live.size).toBe(0), { timeout: 3000 })

    await llm.complete({ prompt: 'x', signal: AbortSignal.timeout(20) }).catch(() => undefined)
    await llm.unload()
    expect(rt.live.size).toBe(0)
    // Stopped on purpose: not taken for a broken GPU.
    await llm.complete({ prompt: 'y' })
    expect((await llm.info())?.backend).toBe('vulkan')
    await llm.unload()
  })

  it('gives the answer its full time after a slow load', async () => {
    const rt = fakeRuntime({ loadMs: 300 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    await waitForModel(llm, 5000)
    expect((await llm.info())?.loaded).toBe(true)
    await llm.unload()
    const slow = createLlm({ paths: llmPaths(), install, ...fakeRuntime({ loadMs: 2000 }) })
    const started = performance.now()
    await waitForModel(slow, 50)
    expect(performance.now() - started).toBeLessThan(1000)
    await expect(
      waitForModel(slow, 5000, AbortSignal.abort(new Error('Creator stopped'))),
    ).rejects.toThrow('Creator stopped')
    await slow.unload()
  })

  it('retries without MTP (still on the GPU) when the speculative instance fails', async () => {
    const rt = fakeRuntime({ failMtp: true })
    const llm = createLlm({ paths: llmPaths(), install: { ...install, mtp: true }, ...rt })
    await llm.complete({ prompt: 'x' })
    expect(rt.spawned).toHaveLength(2)
    expect(rt.spawned[0]).toContain('draft-mtp')
    expect(rt.spawned[1]).not.toContain('draft-mtp')
    expect(rt.spawned[1]).toContain('999')
    expect(await llm.info()).toMatchObject({ backend: 'vulkan', speculative: false })
    await llm.unload()
  })

  it('relaunches once and retries when llama-server crashes mid-request', async () => {
    const rt = fakeRuntime({ crashes: 1 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    const r = await llm.complete({ prompt: 'x' })
    expect(r.text).toBe('hello')
    expect(rt.spawned).toHaveLength(2)
    expect(rt.requests.filter((q) => q.url.endsWith('/chat/completions'))).toHaveLength(2)
    // The next request reuses the relaunched server.
    await llm.complete({ prompt: 'y' })
    expect(rt.spawned).toHaveLength(2)
    await llm.unload()
  })

  it('gives a clear error when the relaunched server crashes too', async () => {
    const rt = fakeRuntime({ crashes: 2 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt })
    await expect(llm.complete({ prompt: 'x' })).rejects.toThrow(/local AI stopped unexpectedly/)
    expect(rt.spawned).toHaveLength(2)
    await llm.unload()
  })

  it('runs up to tuning.parallel requests at once', async () => {
    const rt = fakeRuntime({ delayMs: 20 })
    const llm = createLlm({ paths: llmPaths(), install, ...rt, tuning: { parallel: 2 } })
    await Promise.all([1, 2, 3, 4].map((i) => llm.complete({ prompt: String(i) })))
    expect(rt.maxActive).toBe(2)
    expect(rt.spawned[0]!.join(' ')).toContain('--parallel 2')
    await llm.unload()
  })

  it('warms on demand, but not while a GPU-heavy job holds the iGPU', async () => {
    const rt = fakeRuntime()
    const gpu = new GpuLock()
    const llm = createLlm({ paths: llmPaths(), install, ...rt, gpu })
    let release!: () => void
    const held = gpu.exclusive(() => new Promise<void>((r) => (release = r)))
    await vi.waitFor(() => expect(gpu.contended).toBe(true))
    expect(await llm.warm()).toBe(false)
    expect(rt.spawned).toHaveLength(0)
    // An LLM request waits for the exclusive holder.
    let done = false
    const req = llm.complete({ prompt: 'x' }).then(() => (done = true))
    await new Promise((r) => setTimeout(r, 30))
    expect(done).toBe(false)
    release()
    await held
    await req
    expect(done).toBe(true)
    expect(await llm.warm()).toBe(true)
    expect(llm.busy()).toBe(false)
    expect((await llm.info())?.loaded).toBe(true)
    await llm.unload()
    expect(await createLlm({ paths: llmPaths(), install: () => undefined }).warm()).toBe(false)
  })

  it('structured calls ask for compact JSON (same schema, hint in the system prompt)', () => {
    const schema = { type: 'object', properties: { a: { type: 'string' } } }
    const body = chatBody({ system: 'You edit videos.', prompt: 'p', schema }, true) as {
      messages: Array<{ role: string; content: string }>
      response_format: { json_schema: { schema: object } }
    }
    expect(body.messages[0]).toEqual({
      role: 'system',
      content: `You edit videos.
${COMPACT_JSON_HINT}`,
    })
    expect(body.messages[1]).toEqual({ role: 'user', content: 'p' })
    // The grammar is untouched: whitespace stays legal, the model just does not use it.
    expect(body.response_format.json_schema.schema).toBe(schema)
    // No system prompt of its own: the hint becomes it.
    expect(systemPrompt({ schema }, true)).toBe(COMPACT_JSON_HINT)
    // Free-text calls and the A/B switch leave the prompt alone.
    expect(systemPrompt({ system: 's' }, true)).toBe('s')
    expect(systemPrompt({ system: 's', schema }, false)).toBe('s')
    expect(compactJsonEnabled({})).toBe(true)
    expect(compactJsonEnabled({ REELFORGE_LLM_COMPACT: 'off' })).toBe(false)
    // The hint asks for formatting only, never for shorter content.
    expect(COMPACT_JSON_HINT).toMatch(/minified/)
    expect(COMPACT_JSON_HINT).toMatch(/only the formatting/)
  })

  it('helpers: body defaults, fence-tolerant JSON, mutex ordering after failures', async () => {
    expect(chatBody({ prompt: 'p' })).toMatchObject({
      max_tokens: 512,
      temperature: 0.2,
      stream: false,
    })
    expect(chatBody({ prompt: 'p' })).not.toHaveProperty('response_format')
    // Free text calls are sent unchanged.
    expect(chatBody({ system: 's', prompt: 'p' }).messages).toEqual([
      { role: 'system', content: 's' },
      { role: 'user', content: 'p' },
    ])
    expect(parseJsonOutput('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    const m = createMutex()
    const order: number[] = []
    const a = m.run(async () => {
      order.push(1)
      throw new Error('boom')
    })
    const b = m.run(async () => {
      order.push(2)
      return 2
    })
    await expect(a).rejects.toThrow('boom')
    await expect(b).resolves.toBe(2)
    expect(order).toEqual([1, 2])
  })
})

/* ------------------------------------------------------------------ segments */

const evalSource = (i = 0): { src: SourceInput; sentenceOf: number[]; words: Word[] } => {
  const { words, sentenceOf } = toWords(EVAL_SET[i]!)
  return {
    src: { assetId: 'a1', kind: 'video', start: 0, end: words.at(-1)!.end + SEC, words },
    sentenceOf,
    words,
  }
}

describe('segments', () => {
  it('splits words into sentences at punctuation, long pauses and ~12 s', () => {
    const ws = [
      w('Hello', 0, 300_000),
      w('there.', 400_000, 700_000),
      w('Next', 800_000, 1_000_000),
      w('after', 2_000_000, 2_200_000), // 1 s pause
    ]
    expect(sentences(ws).map((s) => s.map((x) => x.text))).toEqual([
      ['Hello', 'there.'],
      ['Next'],
      ['after'],
    ])
    const long = Array.from({ length: 60 }, (_, i) =>
      w(i === 20 ? 'and,' : 'word', i * 300_000, i * 300_000 + 250_000),
    )
    const runs = sentences(long)
    expect(runs.length).toBeGreaterThan(1)
    expect(runs[0]!.at(-1)!.text).toBe('and,')
  })

  it('makes one speech segment per sentence with padding, trimming edge fillers', () => {
    const { src } = evalSource(0)
    const segs = buildSegments([src])
    expect(segs).toHaveLength(EVAL_SET[0]!.sentences.length)
    expect(segs.map((s) => s.id)).toEqual(segs.map((_, i) => i))
    expect(segs[1]!.text.startsWith('So')).toBe(true)
    for (let i = 1; i < segs.length; i++)
      expect(segs[i]!.start).toBeGreaterThanOrEqual(segs[i - 1]!.start)
    // Greetings score below the claim that makes a good hook.
    expect(segs[0]!.score).toBeLessThan(segs[2]!.score)
  })

  it('treats footage without speech as shots chunked to ~3 s, photos as one segment', () => {
    const src: SourceInput = {
      assetId: 'b',
      kind: 'video',
      start: 0,
      end: 10 * SEC,
      scenes: [4 * SEC],
    }
    expect(isSpeechSource(src)).toBe(false)
    const segs = buildSegments([src, { assetId: 'img', kind: 'image', start: 0, end: 0 }])
    expect(segs.filter((s) => s.assetId === 'b').map((s) => [s.start, s.end])).toEqual([
      [0, 4 * SEC],
      [4 * SEC, 7 * SEC],
      [7 * SEC, 10 * SEC],
    ])
    expect(segs.at(-1)).toMatchObject({ assetId: 'img', kind: 'image', end: 2 * SEC })
    expect(segs[0]!.text).toContain('no speech')
  })

  it('scores lively, keyword-rich speech above filler', () => {
    const lively = 'Nobody tells you this 1 secret that saves 300 dollars!'
      .split(' ')
      .map((t, i) => w(t, i * 300_000, i * 300_000 + 250_000))
    const filler = 'um so yeah uh like I mean okay'
      .split(' ')
      .map((t, i) => w(t, i * 500_000, i * 500_000 + 300_000, { filler: /^(um|uh)$/.test(t) }))
    expect(scoreSpeech(lively)).toBeGreaterThan(scoreSpeech(filler) + 0.2)
  })

  it('describes visual statistics in words and computes them from a sprite', () => {
    expect(describeVisual({ brightness: 0.8, contrast: 0.3, sharpness: 0.2, motion: 0.2 })).toBe(
      'bright · punchy · detailed · fast motion',
    )
    // 2 tiles of 4×2: a flat black tile then a checkerboard.
    const ix = { interval: SEC, columns: 2, rows: 1, tileWidth: 4, tileHeight: 2, count: 2 }
    const gray = new Uint8Array(16)
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 4; x++) gray[y * 8 + 4 + x] = (x + y) % 2 ? 255 : 0
    const s = spriteStats(gray, 8, ix)
    expect(s[0]).toMatchObject({ t: 0, brightness: 0, contrast: 0, sharpness: 0 })
    expect(s[1]!.brightness).toBeCloseTo(0.5)
    expect(s[1]!.sharpness).toBeCloseTo(1)
    expect(s[1]!.motion).toBeCloseTo(0.5)
    expect(s[0]!.motion).toBe(s[1]!.motion)
  })
})

/* ------------------------------------------------------------------ highlights */

describe('highlights', () => {
  const { src, sentenceOf, words } = evalSource(0)
  const segs = buildSegments([src])
  const sentence = (seg: Segment) => sentenceOf[words.findIndex((x) => x.start >= seg.start)]!

  it('prompts with numbered segments, lengths, the target and the topic', () => {
    const p = highlightsPrompt({
      segments: segs,
      target: 30 * SEC,
      topic: 'phone tips',
      vibe: 'energetic',
    })
    expect(p).toContain('30 second reel')
    expect(p).toContain('Topic: phone tips')
    expect(p).toMatch(/#2 \(\d+\.\ds\) "Your phone charger/)
    const long = Array.from({ length: 200 }, (_, i) => ({ ...segs[0]!, id: i, score: i % 7 }))
    const shown = promptSegments(long, 50)
    expect(shown).toHaveLength(50)
    expect(shown.map((s) => s.id)).toEqual(shown.map((s) => s.id).toSorted((a, b) => a - b))
  })

  it('constrains ids to real segments in the schema', () => {
    const schema = highlightsSchema([0, 3, 5], 4) as {
      properties: {
        hook: { properties: { id: { enum: number[] } } }
        moments: { maxItems: number }
      }
    }
    expect(schema.properties.hook.properties.id.enum).toEqual([0, 3, 5])
    expect(schema.properties.moments.maxItems).toBe(4)
  })

  it('parses answers, dropping unknown and duplicate ids', () => {
    const r = parseRanking(
      {
        hook: { id: 2, why: ' bold claim ' },
        moments: [
          { id: 3, score: 8, why: 'a' },
          { id: 3, score: 9, why: 'dup' },
          { id: 99, score: 9, why: 'x' },
          { id: 2, score: 5, why: 'hook again' },
        ],
      },
      segs,
    )
    expect(r).toEqual({
      ranker: 'llm',
      hook: { id: 2, why: 'bold claim' },
      moments: [{ id: 3, score: 0.8, why: 'a' }],
    })
    expect(() => parseRanking({ hook: { id: 99, why: '' }, moments: [] }, segs)).toThrow(
      /unknown hook/,
    )
  })

  it('fits picks to the target: hook first, model order, CTA last, no unchosen filler', () => {
    const rank: Ranking = {
      ranker: 'llm',
      hook: { id: 2, why: 'claim' },
      moments: [11, 3, 4, 8, 9].map((id) => ({ id, score: 0.8, why: 'good' })),
    }
    const ms = fitToTarget(segs, rank, { target: 30 * SEC })
    const order = ms.map((m) => sentence(segs[m.segment]!))
    expect(order[0]).toBe(2)
    expect(ms[0]!.role).toBe('hook')
    expect(order.at(-1)).toBe(11) // "Follow for part two" → payoff
    expect(ms.at(-1)!.role).toBe('payoff')
    expect(order).not.toContain(0)
    expect(order).not.toContain(10)
    const total = ms.reduce((n, m) => n + m.end - m.start, 0)
    expect(total).toBeLessThanOrEqual(30 * SEC + 2.4 * SEC)
  })

  it('tops up a reel the model left far too short, from strong segments only', () => {
    const rank: Ranking = {
      ranker: 'llm',
      hook: { id: 2, why: 'claim' },
      moments: [{ id: 3, score: 0.9, why: 'x' }],
    }
    const ms = fitToTarget(segs, rank, { target: 30 * SEC })
    expect(ms.length).toBeGreaterThan(3)
    expect(ms.map((m) => sentence(segs[m.segment]!))).not.toContain(0)
  })

  it('trims long moments at word ends and builds distinct variants', () => {
    const seg = segs[8]! // long "The fix is simple…" sentence
    const cut = trimSegment(seg, 2 * SEC)
    expect(cut.end - cut.start).toBeLessThanOrEqual(2 * SEC)
    expect(seg.wordEnds).toContain(cut.end)
    const variants = buildVariants(segs, heuristicRanking(segs), 20 * SEC)
    expect(variants.map((v) => v.id)).toContain('story')
    // Every sentence in a reel is said to its end, also in the quick cut.
    const byId = new Map(segs.map((s) => [s.id, s]))
    for (const v of variants)
      for (const m of v.moments) {
        const said = byId.get(m.segment)!
        expect([m.start, m.end]).toEqual([said.start, said.end])
      }
    expect(new Set(variants.map((v) => JSON.stringify(v.moments))).size).toBe(variants.length)
    const ids =
      variants
        .find((v) => v.id === 'chrono')
        ?.moments.slice(1)
        .map((m) => m.segment) ?? []
    expect(ids).toEqual(ids.toSorted((a, b) => a - b))
    for (const v of variants) expect(v.moments[0]!.role).toBe('hook')
  })

  it('falls back to usable cuts when the model errors or exceeds its budget', async () => {
    const options = { sources: [src], target: 30 * SEC }
    const llm: LlmPort = {
      available: async () => true,
      complete: async ({ signal }) => {
        signal?.throwIfAborted()
        throw new Error('Model unavailable')
      },
    }
    const plain = await computeHighlights(options)
    expect(await computeHighlights({ ...options, llm })).toMatchObject({
      ranker: 'heuristic',
      variants: plain.variants,
    })
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    try {
      expect(await computeHighlights({ ...options, llm })).toMatchObject({
        ranker: 'heuristic',
        variants: plain.variants,
      })
      expect(timeout).toHaveBeenCalledWith(20_000)
      const cancelled = { ...options, llm, signal: AbortSignal.abort(new Error('Creator stopped')) }
      await expect(computeHighlights(cancelled)).rejects.toThrow('Creator stopped')
    } finally {
      timeout.mockRestore()
    }
  })

  it('puts no one-word hook on a reel when a real line was written', () => {
    const rest = { caption: 'A caption.', hashtags: ['a1', 'b2', 'c3', 'd4', 'e5'] }
    expect(parseCopy({ hooks: ['wait', 'he did it again'], ...rest }).hooks).toEqual([
      'he did it again',
    ])
    expect(parseCopy({ hooks: ['wait'], ...rest }).hooks).toEqual(['wait'])
    expect(parseCopy({ hooks: ['待って', 'wait'], ...rest }).hooks).toEqual(['待って'])
  })

  it('keeps equipment adjustments out of the prompt and rejects them even if returned', async () => {
    const { src } = evalSource(1)
    const all = buildSegments([src])
    const aside = all.find((s) => s.text.includes('camera'))!
    expect(aside).toBeDefined()
    const result = await computeHighlights({
      sources: [src],
      target: 60 * SEC,
      llm: {
        available: async () => true,
        complete: async (req) => {
          expect(req.prompt).not.toContain('move the camera')
          return {
            text: '',
            tokensPerSecond: 10,
            json: {
              hook: { id: 1, why: 'hook' },
              moments: [{ id: aside.id, score: 10, why: 'action' }],
            },
          }
        },
      },
    })
    expect(result.ranker).toBe('llm')
    expect(result.variants.flatMap((v) => v.moments).some((m) => m.segment === aside.id)).toBe(
      false,
    )
  })
  it('runs heuristically without an LLM and with one when available', async () => {
    const plain = await computeHighlights({ sources: [src], target: 30 * SEC })
    expect(plain.ranker).toBe('heuristic')
    expect(plain.variants.length).toBeGreaterThan(0)
    const seen: LlmRequest[] = []
    const llm: LlmPort = {
      available: async () => true,
      complete: async (req) => {
        seen.push(req)
        return {
          text: '',
          json: {
            hook: { id: 9, why: 'result' },
            moments: [
              { id: 2, score: 9, why: 'claim' },
              { id: 4, score: 7, why: 'why' },
              { id: 8, score: 8, why: 'fix' },
            ],
          },
          tokensPerSecond: 10,
        }
      },
      info: async () => ({ model: 'fake.gguf', backend: 'cpu', loaded: true }),
    }
    const smart = await computeHighlights({ sources: [src], target: 30 * SEC, llm })
    expect(smart).toMatchObject({ ranker: 'llm', model: 'fake.gguf', tokensPerSecond: 10 })
    expect(smart.variants[0]!.moments[0]!.reason).toBe('result')
    expect(seen[0]!.schema).toBeDefined()
  })
})

/* ------------------------------------------------------------------ copywriter */

describe('copywriter', () => {
  it('prompts in the requested language and condenses long transcripts', () => {
    expect(copyPrompt({ transcript: 'hola', language: 'es' })).toContain(
      'Write everything in Spanish.',
    )
    expect(copyPrompt({ topic: 'travel' })).toContain('no speech')
    const long = 'word '.repeat(5000)
    const c = condense(long, 300)
    expect(c.length).toBeLessThanOrEqual(310)
    expect(c).toContain('…')
    expect(COPY_SCHEMA.properties.hooks.minItems).toBe(3)
  })

  it('cleans hooks and hashtags', () => {
    expect(cleanHook('  "Stop doing this #fail"  ')).toBe('Stop doing this')
    expect(cleanHashtags(['Travel Tips', '#travel', 'travel', '#', '#café', 'a'])).toEqual([
      '#traveltips',
      '#travel',
      '#café',
    ])
    expect(
      parseCopy({
        hooks: ['A b c', 'A b c', '"Hey you"'],
        caption: ' Nice ',
        hashtags: ['x1', 'y2'],
      }),
    ).toEqual({
      hooks: ['A b c', 'Hey you'],
      caption: 'Nice',
      // Topped up to the minimum with broad tags.
      hashtags: ['#x1', '#y2', '#reels', '#reelsinstagram', '#explore'],
    })
    // Lines across the reel and the closing line: cleaned, never a repeat of a hook.
    expect(
      parseCopy({
        hooks: ['Slow mornings'],
        caption: 'c',
        hashtags: ['a1', 'b2', 'c3', 'd4', 'e5'],
        lines: ['"golden light"', 'slow mornings', 'coffee first #cafe', 'x'],
        ending: ' save this for later ',
      }),
    ).toMatchObject({ lines: ['golden light', 'coffee first'], ending: 'save this for later' })
    expect(COPY_SCHEMA.required).toContain('lines')
    expect(() => parseCopy({ hooks: ['', '#'], caption: 'c', hashtags: [] })).toThrow(
      /no usable hook/,
    )
  })

  it('tops short hashtag lists up from the topic and vibe, then broad tags', () => {
    // The model's tags merge on cleaning ("#Travel" = "travel"): 2 left.
    const tags = cleanHashtags(['#Travel', 'travel', '#BaliTrip'])
    expect(topUpHashtags(tags, { topic: 'Bali street food', vibe: 'Cinematic' })).toEqual([
      '#travel',
      '#balitrip',
      '#balistreetfood',
      '#bali',
      '#street',
    ])
    expect(topUpHashtags(tags)).toEqual([
      '#travel',
      '#balitrip',
      '#reels',
      '#reelsinstagram',
      '#explore',
    ])
    expect(topUpHashtags(tags, { vibe: 'Cinematic' })).toHaveLength(MIN_HASHTAGS)
    // Already enough: untouched.
    const seven = ['#a1', '#b2', '#c3', '#d4', '#e5', '#f6', '#g7']
    expect(topUpHashtags(seven, { topic: 'x' })).toEqual(seven)
  })
})

/* ------------------------------------------------------------------ emphasis */

describe('emphasis', () => {
  it('maps keywords onto first unmarked occurrences with capped emoji', () => {
    const words =
      'The battery is at one hundred percent and the battery is hot today so we wait a bit'.split(
        ' ',
      )
    const marks = mapKeywords(
      {
        keywords: [
          { word: 'battery', emoji: '🔋' },
          { word: 'Battery', emoji: '🔋' },
          { word: 'hundred percent', emoji: '💯' },
          { word: 'nothing', emoji: '' },
          { word: 'hot', emoji: 'nope' },
        ],
      },
      words,
      100,
    )
    expect(marks.map((m) => m.index)).toEqual([101, 105, 109])
    expect(marks.filter((m) => m.emoji)).toHaveLength(1)
    expect(isEmoji('🔥')).toBe(true)
    expect(isEmoji('👍🏽')).toBe(true)
    expect(isEmoji('🇪🇸')).toBe(true)
    expect(isEmoji('ok')).toBe(false)
  })

  it('numbers sentences for chapters and maps them back to word indices', () => {
    const words = 'One. Two words. Three here now. Four.'.split(' ')
    const starts = sentenceStarts(words)
    expect(starts).toEqual([0, 1, 3, 6])
    expect(chaptersPrompt(words, starts)).toContain('#2 Three here now.')
    expect(
      parseChapters(
        {
          chapters: [
            { sentence: 2, title: ' Middle ' },
            { sentence: 0, title: 'Intro' },
            { sentence: 9, title: 'x' },
          ],
        },
        starts,
      ),
    ).toEqual([
      { index: 0, title: 'Intro' },
      { index: 3, title: 'Middle' },
    ])
  })
})

/* ------------------------------------------------------------------ jobs */

describe('LLM jobs', () => {
  const root = path.join(tmp.dir, 'jobs')
  const paths = makePaths(root)
  const store = new MemoryStore()
  const { words } = toWords(EVAL_SET[1]!)
  store.putAsset(
    makeAsset('v1', 'pasta.mp4', {
      duration: words.at(-1)!.end + SEC,
      transcript: words,
      scenes: [],
    }),
  )

  const fakeLlm = (available: boolean): LlmPort => ({
    available: async () => available,
    complete: async (req) => {
      const props = (req.schema as { properties: Record<string, unknown> }).properties
      if ('hooks' in props)
        return {
          text: '',
          json: {
            hooks: ['One one', 'Two two', 'Three three'],
            caption: 'Cap tion',
            hashtags: ['#pasta', 'food'],
          },
          tokensPerSecond: 9,
        }
      if ('keywords' in props)
        return {
          text: '',
          json: { keywords: [{ word: 'pasta', emoji: '🍝' }] },
          tokensPerSecond: 9,
        }
      return {
        text: '',
        json: { hook: { id: 1, why: 'claim' }, moments: [{ id: 3, score: 9, why: 'secret' }] },
        tokensPerSecond: 9,
      }
    },
  })
  const jobs = (available: boolean) =>
    Object.fromEntries(createLlmJobs(() => fakeLlm(available)).map((j) => [j.kind, j]))

  it('registers three ai-class jobs', () => {
    const defs = createLlmJobs(() => fakeLlm(true))
    expect(defs.map((d) => [d.kind, d.resource])).toEqual([
      ['highlights', 'ai'],
      ['copywriter', 'ai'],
      ['emphasis', 'ai'],
    ])
  })

  it('highlights uses cached analysis and works without the LLM', async () => {
    for (const available of [true, false]) {
      const ctx = makeContext(
        'highlights',
        { sources: [{ assetId: 'v1' }], target: 20 * SEC },
        paths,
        store,
      )
      const r = (await jobs(available).highlights!.handler(ctx)) as {
        ranker: string
        variants: unknown[]
      }
      expect(r.ranker).toBe(available ? 'llm' : 'heuristic')
      expect(r.variants.length).toBeGreaterThan(0)
      expect(ctx.progressLog.at(-1)!.p).toBe(1)
    }
  })

  it.each([
    ['one stray word', 1, 0, 8, undefined, true, false],
    ['speech outside the trim', 8, 5, 15, undefined, true, false],
    ['sparse background lyrics', 8, 0, 60, '   ', true, false],
    ['an explicit topic on silent footage', 0, 0, 8, 'seaside', true, true],
    ['a short spoken trim', 8, 0, 4, undefined, true, true],
    ['an explicit opt-out with speech and topic', 8, 0, 4, 'seaside', false, false],
  ] as const)('routes highlights for %s', async (_, count, start, end, topic, useLlm, expected) => {
    const local = new MemoryStore()
    const transcript = 'Watch the storm arrive. Wait for the rainbow.'
      .split(' ')
      .slice(0, count)
      .map((text, i) => w(text, i * 500_000, i * 500_000 + 400_000))
    local.putAsset(
      makeAsset('take', 'take.mp4', { duration: 60 * SEC, transcript, thumbnails: 'failed' }),
    )
    const resolve = vi.fn<() => LlmPort>(() => fakeLlm(true))
    const job = createLlmJobs(resolve).find((j) => j.kind === 'highlights')!
    const ctx = makeContext(
      'highlights',
      {
        sources: [{ assetId: 'take', start: start * SEC, end: end * SEC }],
        target: 6 * SEC,
        topic,
        useLlm,
      },
      paths,
      local,
    )
    const result = await job.handler(ctx)
    expect(resolve).toHaveBeenCalledTimes(expected ? 1 : 0)
    expect(result).toMatchObject({ ranker: expected ? 'llm' : 'heuristic' })
  })

  it('skips speech sprites and decodes only once for silent cuts of the same video', async () => {
    const scan = vi.spyOn(visual, 'assetVisualStats').mockResolvedValue(undefined)
    try {
      const run = (sources: Array<{ assetId: string; start?: number }>) =>
        jobs(false).highlights!.handler(
          makeContext('highlights', { sources, target: 20 * SEC }, paths, store),
        )
      const clip = { assetId: 'v1' }
      await run([clip])
      expect(scan).not.toHaveBeenCalled()
      const end = { ...clip, start: words.at(-1)!.end }
      await run([clip, end, end])
      expect(scan).toHaveBeenCalledTimes(1)
    } finally {
      scan.mockRestore()
    }
  })
  it.each([
    [2, 1],
    [8, 2],
  ])(
    'limits cold decodes on %i threads to %i and keeps timeline order',
    async (cpuThreads, limit) => {
      const local = new MemoryStore()
      const sources = ['a', 'b', 'c', 'd'].map((assetId) => {
        local.putAsset(makeAsset(assetId, assetId + '.jpg', { kind: 'image' }))
        return { assetId }
      })
      let active = 0,
        peak = 0
      const scan = vi.spyOn(visual, 'assetVisualStats').mockImplementation(async () => {
        active++
        peak = Math.max(peak, active)
        await Promise.resolve()
        active--
        return undefined
      })
      try {
        const r = (await jobs(false).highlights!.handler(
          makeContext('highlights', { sources, target: 10 * SEC }, paths, local, { cpuThreads }),
        )) as { variants: Array<{ moments: Array<{ assetId: string; segment: number }> }> }
        expect(peak).toBe(limit)
        expect(scan).toHaveBeenCalledTimes(sources.length)
        expect(r.variants.length).toBeGreaterThan(0)
        for (const m of r.variants.flatMap((v) => v.moments))
          expect(m.assetId).toBe(sources[m.segment]!.assetId)
      } finally {
        scan.mockRestore()
      }
    },
  )
  it('stops loading further thumbnails and never ranks a cancelled edit', async () => {
    const controller = new AbortController()
    const local = new MemoryStore()
    const sources = ['a', 'b', 'c'].map((assetId) => {
      local.putAsset(makeAsset(assetId, assetId + '.jpg', { kind: 'image' }))
      return { assetId }
    })
    const scan = vi.spyOn(visual, 'assetVisualStats').mockImplementation(async () => {
      controller.abort(new Error('Cancelled by editor'))
      return undefined
    })
    try {
      const ctx = makeContext(
        'highlights',
        { sources, target: 10 * SEC },
        paths,
        local,
        { cpuThreads: 2 },
        controller.signal,
      )
      await expect(jobs(false).highlights!.handler(ctx)).rejects.toThrow('Cancelled by editor')
      expect(scan).toHaveBeenCalledTimes(1)
    } finally {
      scan.mockRestore()
    }
  })
  it('validates payloads', async () => {
    const ctx = makeContext('highlights', { sources: [], target: 1 }, paths, store)
    await expect(jobs(true).highlights!.handler(ctx)).rejects.toThrow(/invalid payload/)
  })

  it('copywriter and emphasis need the LLM and return cleaned output', async () => {
    const copyCtx = makeContext('copywriter', { assetIds: ['v1'], language: 'en' }, paths, store)
    expect(await jobs(true).copywriter!.handler(copyCtx)).toMatchObject({
      hooks: ['One one', 'Two two', 'Three three'],
      hashtags: ['#pasta', '#food', '#reels', '#reelsinstagram', '#explore'],
    })
    await expect(jobs(false).copywriter!.handler(copyCtx)).rejects.toBeInstanceOf(
      LlmUnavailableError,
    )
    const emCtx = makeContext('emphasis', { words: words.map((x) => x.text) }, paths, store)
    const em = (await jobs(true).emphasis!.handler(emCtx)) as {
      marks: Array<{ index: number; emoji?: string }>
    }
    expect(words[em.marks[0]!.index]!.text.toLowerCase()).toContain('pasta')
    await expect(jobs(false).emphasis!.handler(emCtx)).rejects.toBeInstanceOf(LlmUnavailableError)
  })
})
