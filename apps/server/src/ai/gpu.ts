/**
 * iGPU arbitration between the LLM and the other GPU-heavy models.
 *
 * The LLM (llama.cpp Vulkan), whisper on the GPU (FFmpeg's whisper filter) and matting
 * (MODNet on DirectML) each want a few GB of the shared memory and the whole iGPU. LLM
 * requests take a *shared* lease (any number at once, they queue inside llama-server); a
 * GPU-heavy job takes the *exclusive* lease: it waits for running LLM requests, blocks new
 * ones (writer preference, so a stream of LLM calls cannot starve it) and runs `before`
 * (unload the LLM) first. CPU work (Parakeet ASR, tagging, beats, faces, objects) takes no
 * lease and overlaps freely with the LLM.
 */

type Waiter = () => void

export class GpuLock {
  #shared = 0
  #exclusive = false
  #exclusiveWaiting = 0
  #waiters: Waiter[] = []

  /** True while a GPU-heavy job holds or waits for the GPU (an LLM warm-up should skip). */
  get contended(): boolean {
    return this.#exclusive || this.#exclusiveWaiting > 0
  }

  get sharedHolders(): number {
    return this.#shared
  }

  #wake(): void {
    const w = this.#waiters
    this.#waiters = []
    for (const f of w) f()
  }

  /** Waits for the next state change. Callers re-check and take the lease synchronously. */
  #wait(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.#waiters = this.#waiters.filter((x) => x !== wake)
        reject(signal?.reason instanceof Error ? signal.reason : new Error('cancelled'))
      }
      const wake: Waiter = () => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      this.#waiters.push(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Runs `fn` holding a shared lease (LLM requests and warm-ups). */
  async shared<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    // Check and take in the same tick (no await in between), so two acquirers never race.
    while (this.#exclusive || this.#exclusiveWaiting > 0) await this.#wait(signal)
    this.#shared++
    try {
      return await fn()
    } finally {
      this.#shared--
      this.#wake()
    }
  }

  /** Runs `before` then `fn` holding the GPU alone (whisper-GPU, matting). */
  async exclusive<T>(
    fn: () => Promise<T>,
    opts: { before?: () => Promise<void>; signal?: AbortSignal } = {},
  ): Promise<T> {
    this.#exclusiveWaiting++
    try {
      while (this.#exclusive || this.#shared > 0) await this.#wait(opts.signal)
    } finally {
      this.#exclusiveWaiting--
      // An aborted waiter must release the LLM requests it was holding back.
      this.#wake()
    }
    this.#exclusive = true
    try {
      await opts.before?.()
      return await fn()
    } finally {
      this.#exclusive = false
      this.#wake()
    }
  }
}

/** The process-wide lock (one iGPU per host). */
export const gpuLock = new GpuLock()
