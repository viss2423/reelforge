/** One model on a thread of its own: see session.ts for the messages. */
import { parentPort, workerData } from 'node:worker_threads'
import * as ort from 'onnxruntime-node'
import { plain, tensors, type SessionReply, type SessionRequest } from './session.ts'

const port = parentPort
if (!port) throw new Error('ai/session.worker.ts must run in a worker thread')

const { model, options } = workerData as {
  model: string
  options: ort.InferenceSession.SessionOptions
}
const session = await ort.InferenceSession.create(model, options)
const reply = (m: SessionReply): void => port.postMessage(m)

const handle = async (m: SessionRequest): Promise<void> => {
  try {
    if (m.do === 'release') {
      await session.release()
      reply({ id: m.id })
      port.close()
      return
    }
    reply({ id: m.id, result: plain(await session.run(tensors(m.feeds))) })
  } catch (err) {
    reply({ id: m.id, error: err instanceof Error ? err.message : String(err) })
  }
}
// One at a time, in order: the runtime runs on this thread anyway.
let last = Promise.resolve()
port.on('message', (m: SessionRequest) => {
  last = last.then(() => handle(m))
})
const { inputNames, outputNames, inputMetadata } = session
reply({ id: 0, inputNames, outputNames, inputMetadata })
