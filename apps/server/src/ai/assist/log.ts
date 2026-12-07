/**
 * Learning log: chat and Ask-to-edit requests the assistant could not do (not understood,
 * or undone right after they ran). Private and local: only the request text, the intent
 * names that ran, the outcome and which reader (keywords or the model) handled it — no
 * media, no project content. A developer turns entries into corpus cases
 * (packages/core/test/chat-corpus.ts; `LOG=1 node apps/server/bench/chat-eval.ts`).
 *
 * Stored as JSON lines at `<data>/assist/requests.jsonl`, newest last. Appends are
 * serialised in-process; past the cap (plus slack) the file is rewritten with the newest
 * `limit` entries through a uniquely named temp file and a rename, so concurrent requests
 * never share one temp name.
 */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

/** Entries kept (the newest). */
export const ASSIST_LOG_LIMIT = 500
/** Longest request text stored. */
export const ASSIST_REQUEST_MAX = 300

export const AssistLogInput = z.object({
  surface: z.enum(['chat', 'ask']),
  request: z.string().trim().min(1).max(ASSIST_REQUEST_MAX),
  /** Raw intent / action names that ran (empty when nothing was understood). */
  intents: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  outcome: z.enum(['not_understood', 'undone']),
  ranker: z.enum(['llm', 'keywords']),
})
export type AssistLogInput = z.input<typeof AssistLogInput>

export const AssistLogEntry = AssistLogInput.extend({ at: z.string().min(1).max(40) })
export type AssistLogEntry = z.output<typeof AssistLogEntry>

/** `<data>/assist/requests.jsonl` */
export const assistLogFile = (root: string): string => path.join(root, 'assist', 'requests.jsonl')

const RENAME_RETRIES = 5

/** Windows can refuse a rename for a moment (an open handle, antivirus): retry briefly. */
const renameRetry = async (from: string, to: string): Promise<void> => {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= RENAME_RETRIES || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY'))
        throw err
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 20 * (i + 1)))
    }
  }
}

const parseLines = (text: string): AssistLogEntry[] => {
  const out: AssistLogEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = AssistLogEntry.safeParse(JSON.parse(line))
      if (e.success) out.push(e.data)
    } catch {
      // A torn line (crash mid-append) is skipped, never fatal.
    }
  }
  return out
}

export class AssistLog {
  readonly file: string
  readonly limit: number
  #queue: Promise<unknown> = Promise.resolve()
  /** Lines in the file (counted on first use). */
  #lines: number | undefined

  constructor(file: string, limit = ASSIST_LOG_LIMIT) {
    this.file = file
    this.limit = limit
  }

  /** One file operation at a time (appends, compaction, reads and clears never interleave). */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn)
    this.#queue = run.catch(() => undefined)
    return run
  }

  async #read(): Promise<AssistLogEntry[]> {
    try {
      return parseLines(await readFile(this.file, 'utf8'))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
  }

  /** Keeps the newest `limit` entries (temp file with a unique name, then rename). */
  async #compact(): Promise<void> {
    const keep = (await this.#read()).slice(-this.limit)
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, keep.map((e) => `${JSON.stringify(e)}\n`).join(''))
      await renameRetry(tmp, this.file)
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
    this.#lines = keep.length
  }

  /** Appends one entry (validated; `at` is set here). */
  append(input: AssistLogInput, now = new Date()): Promise<AssistLogEntry> {
    const entry = AssistLogEntry.parse({ ...AssistLogInput.parse(input), at: now.toISOString() })
    return this.#serial(async () => {
      await mkdir(path.dirname(this.file), { recursive: true })
      // First use: count the lines, and end a line torn by a crash mid-append (no newline
      // at the end), else this entry would be glued onto it and lost with it.
      let lead = ''
      if (this.#lines === undefined) {
        const text = await readFile(this.file, 'utf8').catch((err: unknown) => {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
          throw err
        })
        this.#lines = parseLines(text).length
        if (text && !text.endsWith('\n')) lead = '\n'
      }
      await appendFile(this.file, `${lead}${JSON.stringify(entry)}\n`)
      this.#lines++
      // Slack keeps compaction rare: at most limit + 20 % lines on disk.
      if (this.#lines > this.limit + Math.ceil(this.limit / 5)) await this.#compact()
      return entry
    })
  }

  /** Entries, newest first (at most `limit`). */
  list(limit = this.limit): Promise<AssistLogEntry[]> {
    return this.#serial(async () =>
      (await this.#read()).slice(-Math.min(limit, this.limit)).toReversed(),
    )
  }

  clear(): Promise<void> {
    return this.#serial(async () => {
      await rm(this.file, { force: true })
      this.#lines = 0
    })
  }
}
