import { runShots } from './transnet.ts'
import type { ShotReply, ShotRequest } from './isolated.ts'

const controller = new AbortController()
process.once('disconnect', () => controller.abort())
const send = (m: ShotReply) => {
  if (process.connected) process.send?.(m)
}
process.once('message', (request: ShotRequest) => {
  void runShots({ ...request, signal: controller.signal, onTime: (time) => send({ time }) }, 'dml')
    .then(
      (result) => send({ result }),
      (err: unknown) => send({ error: err instanceof Error ? err.message : String(err) }),
    )
    .finally(() => {
      if (process.connected) process.disconnect?.()
    })
})
