/** The server's side of keeper.ts. Without a keeper (development, Docker, tests) all of it is idle. */

/**
 * `ready`: loaded, may be told to go. `restart`: somebody asked for the installed version. `left`:
 * the library is closed. `up`: it answers.
 */
export type ToKeeper = 'ready' | 'restart' | 'left' | 'up'
/**
 * `go`: open the library and listen. `leave`: the next version is ready, finish up. `stay`: it is
 * not coming. `stop`: end for good.
 */
export type FromKeeper = 'go' | 'leave' | 'stay' | 'stop'

export interface Kept {
  say(message: ToKeeper): void
  on(message: FromKeeper, what: () => void): void
  /** The keeper is gone: a server nobody keeps must not hold the port. */
  onAlone(what: () => void): void
  /** From now on the connection to the keeper does not keep this process alive. */
  release(): void
}

export const keptServer = (): Kept | undefined => {
  if (!process.env.REELFORGE_KEPT || !process.send) return undefined
  return {
    say: (message) => void process.send?.(message, () => undefined),
    on: (message, what) =>
      void process.on('message', (m) => {
        if (m === message) what()
      }),
    onAlone: (what) => void process.once('disconnect', what),
    release: () => process.channel?.unref(),
  }
}
