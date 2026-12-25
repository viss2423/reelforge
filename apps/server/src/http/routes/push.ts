/** Notifications of this device: the host's public key, on, off, and one to try it. */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type AppDeps, deviceOf, parse } from '../deps.ts'
import { HttpError } from '../errors.ts'

const key = (bytes: number) =>
  z
    .string()
    .max(200)
    .regex(/^[\w-]+=*$/)
    .refine((s) => Buffer.from(s, 'base64url').length === bytes, 'wrong length')

const Subscribe = z.object({
  endpoint: z.url().max(2048),
  keys: z.object({ p256dh: key(65), auth: key(16) }),
  origin: z.url({ protocol: /^https?$/ }).max(300),
})

export const pushRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { push } = deps
  if (!push) return

  app.get('/api/push', (req) => ({ key: push.publicKey, on: push.has(deviceOf(req).id) }))

  app.post('/api/push', (req, reply) => {
    const { endpoint, keys, origin } = parse(Subscribe, req.body)
    const s = { endpoint, ...keys, origin: new URL(origin).origin }
    if (!push.subscribe(deviceOf(req).id, s))
      throw new HttpError(400, 'bad_request', 'not a push service')
    return reply.code(204).send()
  })

  app.delete('/api/push', (req, reply) => {
    push.unsubscribe(deviceOf(req).id)
    return reply.code(204).send()
  })

  app.post('/api/push/test', async (req) => ({ sent: await push.test(deviceOf(req).id) }))

  const off = deps.auth.onRevoke((id) => push.unsubscribe(id))
  app.addHook('onClose', async () => off())
}
