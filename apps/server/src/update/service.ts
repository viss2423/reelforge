/**
 * Self-update bookkeeping on the server side. The updater itself is
 * `scripts/windows/update.ps1`, run every few minutes by a scheduled task (and on demand from
 * Settings → "Check for updates now"). It talks to the server only through loopback admin
 * routes and two files in `<data>\releases`:
 *
 * - `state.json` (written by the script): last check, its result, the deployed / available
 *   commit — shown in Settings.
 * - the `updates.settings` row in SQLite (written here): `enabled` — the script reads it from
 *   `GET /api/admin/status` and does nothing while updates are switched off.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export interface UpdateSettings {
  /** Deploy new commits of main automatically (after CI passed). */
  enabled: boolean
}

/** What update.ps1 last reported (all fields optional: the file may be from an older script). */
export interface UpdateState {
  lastCheckAt?: string
  /** up-to-date | deployed | deferred | waiting-ci | failed | rolled-back | disabled | checking */
  result?: string
  message?: string
  currentSha?: string
  availableSha?: string
  deployedAt?: string
}

export interface UpdateServiceOptions {
  dataDir: string
  /** Repository / release root that contains scripts/windows/update.ps1. */
  root: string
  settings: { get(): UpdateSettings | undefined; set(v: UpdateSettings): void }
  platform?: NodeJS.Platform
  /** Process spawner (tests). */
  spawnFn?: typeof spawn
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { enabled: true }

export class UpdateService {
  readonly #o: UpdateServiceOptions

  constructor(opts: UpdateServiceOptions) {
    this.#o = opts
  }

  get settings(): UpdateSettings {
    return { ...DEFAULT_UPDATE_SETTINGS, ...this.#o.settings.get() }
  }

  setEnabled(enabled: boolean): UpdateSettings {
    const next = { ...this.settings, enabled }
    this.#o.settings.set(next)
    return next
  }

  get script(): string {
    return path.join(this.#o.root, 'scripts', 'windows', 'update.ps1')
  }

  /** The updater can run here (Windows host with the script present). */
  get available(): boolean {
    return (this.#o.platform ?? process.platform) === 'win32' && existsSync(this.script)
  }

  async state(): Promise<UpdateState | null> {
    try {
      const text = await readFile(path.join(this.#o.dataDir, 'releases', 'state.json'), 'utf8')
      const j = JSON.parse(text.replace(/^﻿/, '')) as Record<string, unknown>
      const out: UpdateState = {}
      for (const k of [
        'lastCheckAt',
        'result',
        'message',
        'currentSha',
        'availableSha',
        'deployedAt',
      ] as const)
        if (typeof j[k] === 'string') out[k] = j[k]
      return out
    } catch {
      return null
    }
  }

  /**
   * Run the updater once now, detached (it may restart this very server). `false` when the
   * updater is not available on this host.
   */
  checkNow(): boolean {
    if (!this.available) return false
    const child = (this.#o.spawnFn ?? spawn)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        this.script,
        '-DataDir',
        this.#o.dataDir,
        '-Now',
      ],
      { detached: true, stdio: 'ignore', windowsHide: true },
    )
    child.on('error', () => undefined)
    child.unref()
    return true
  }
}
