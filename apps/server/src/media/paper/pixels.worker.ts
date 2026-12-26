/** Makes the pixels of a paper piece beside the server, which goes on answering meanwhile. */
import { parentPort } from 'node:worker_threads'
import { cutPiece, scrapOf, sheetOf, tornPiece } from './pixels.ts'

export const MAKERS = { torn: tornPiece, cut: cutPiece, sheet: sheetOf, scrap: scrapOf }
export type Makers = typeof MAKERS

parentPort?.on('message', ({ kind, args }: { kind: keyof Makers; args: never[] }) => {
  const made = (MAKERS[kind] as (...a: never[]) => ReturnType<Makers[keyof Makers]>)(...args)
  const data = made && 'data' in made ? made.data : made
  parentPort!.postMessage({ made }, data ? [data.buffer as ArrayBuffer] : [])
})
