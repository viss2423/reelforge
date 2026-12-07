/**
 * Learning log of the reel chat and the Ask-to-edit bar (see `ai/assist/log.ts`): requests
 * the assistant could not do, kept on the host so a developer can turn them into corpus
 * cases. Private: request text, intent names, outcome and reader only.
 *
 *   POST   /api/assist/log   { surface, request, intents, outcome, ranker } → 201 entry
 *   GET    /api/assist/log   ?limit= → { entries } (newest first)
 *   DELETE /api/assist/log   → 204
 */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ASSIST_LOG_LIMIT, AssistLog, AssistLogInput, assistLogFile } from '../../ai/assist/log.ts'
import { type AppDeps, parse } from '../deps.ts'

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(ASSIST_LOG_LIMIT).optional(),
})

export const assistRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const log = new AssistLog(assistLogFile(deps.paths.root))

  app.post('/api/assist/log', { bodyLimit: 16 * 1024 }, async (req, reply) => {
    const entry = await log.append(parse(AssistLogInput, req.body))
    return reply.code(201).send(entry)
  })

  app.get('/api/assist/log', async (req, reply) => {
    const { limit } = parse(ListQuery, req.query)
    void reply.header('cache-control', 'no-store')
    return { entries: await log.list(limit) }
  })

  app.delete('/api/assist/log', async (_req, reply) => {
    await log.clear()
    return reply.code(204).send()
  })
}
