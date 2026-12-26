/**
 * A planned restart (an update was installed), as the running server sees it. With a keeper the
 * next version is made ready first, and this one goes on working meanwhile (keeper.ts).
 */
import type { Kept } from './kept.ts'

/**
 * `preparing`: the next version is loading. `waiting`: it is ready, but somebody's work is not
 * done yet. `failed`: it did not start, this version stays.
 */
export type RestartState = 'preparing' | 'waiting' | 'failed'

export interface RestartOptions {
  kept: Kept | undefined
  /** Work a restart would interrupt. */
  busy: () => boolean
  /** Close everything and end. */
  leave: () => void
  /** Work that takes longer is interrupted; it goes on after the restart. */
  patienceMs?: number
  checkMs?: number
  /** This version was brought back: the one meant to replace it did not come up. */
  stayed?: boolean
}

export class Restart {
  #state: RestartState | undefined
  #ifIdle = false
  readonly #o: RestartOptions

  constructor(o: RestartOptions) {
    this.#o = o
    if (o.stayed) this.#state = 'failed'
    o.kept?.on('leave', () => this.#leave())
    o.kept?.on('stay', () => {
      this.#state = 'failed'
    })
  }

  /** For the updater (GET /api/admin/status). */
  get state(): RestartState | undefined {
    return this.#state
  }

  /** `ifIdle`: nobody's work is to be interrupted. */
  request(ifIdle: boolean): void {
    if (!this.#o.kept) {
      this.#state = 'waiting'
      return this.#o.leave()
    }
    if (this.#state === 'preparing' || this.#state === 'waiting') return
    this.#ifIdle = ifIdle
    this.#state = 'preparing'
    this.#o.kept.say('restart')
  }

  #leave(): void {
    this.#state = 'waiting'
    const until = Date.now() + (this.#ifIdle ? (this.#o.patienceMs ?? 15 * 60_000) : 0)
    const look = (): void => {
      if (this.#state !== 'waiting') return
      if (this.#o.busy() && Date.now() < until) setTimeout(look, this.#o.checkMs ?? 250)
      else this.#o.leave()
    }
    look()
  }
}
