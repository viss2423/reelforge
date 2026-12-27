/** Reels the host makes by itself: asking for one, how far it is, and what the edit was. */
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { reelIdeas } from '../../reels/ideas.ts'
import type { MakeOptions, ReelMaker } from '../../reels/maker.ts'
import { type AppDeps, parse } from '../deps.ts'
import { HttpError, notFound } from '../errors.ts'

const IdParams = z.object({ id: z.string().min(1).max(64) })
const MakeBody = z.object({
  // The rest is the app's own (AutoEditOptions): the same code reads it here.
  options: z.looseObject({
    target: z.number().min(1).max(600),
    vibe: z.string().max(64),
    by: z.enum(['ai', 'pro']).optional(),
  }),
  clips: z
    .array(
      z.object({
        assetId: z.string().min(1).max(64).optional(),
        soundtrack: z
          .object({ length: z.number().positive(), start: z.enum(['start', 'drop']) })
          .optional(),
      }),
    )
    .max(500)
    .default([]),
})
const ClipsBody = z.object({ count: z.number().int().min(0).max(500) })

export const reelRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { store, reels } = deps
  app.get('/api/reels/ideas', async () => reelIdeas(store))

  // (404: the app then makes the edit itself.)
  if (!reels) return

  const project = (params: unknown): string => {
    const { id } = parse(IdParams, params)
    if (!store.getProject(id)) throw notFound('project')
    return id
  }

  app.post('/api/projects/:id/make', { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const id = project(req.params)
    const { options, clips } = parse(MakeBody, req.body)
    for (const c of clips)
      if (c.assetId && !store.getAsset(c.assetId)) throw notFound(`asset ${c.assetId}`)
    if (!(await reels.able())) throw new HttpError(501, 'unavailable', 'not on this computer')
    return reply.code(202).send(reels.make(id, options as unknown as MakeOptions, clips))
  })

  // Most reels were never made by the host: that is an answer, not an error.
  app.get('/api/projects/:id/make', async (req, reply) => {
    const status = reels.status(project(req.params))
    return status ?? reply.code(204).send()
  })

  app.get('/api/projects/:id/make/outcome', async (req, reply) => {
    const outcome = reels.outcome(project(req.params))
    if (!outcome) throw notFound('edit')
    return reply.type('application/json; charset=utf-8').send(outcome)
  })

  app.post('/api/projects/:id/make/clips', async (req) => ({
    slots: reels.expect(project(req.params), parse(ClipsBody, req.body).count),
  }))

  const act = (name: string, run: (r: ReelMaker, id: string) => void) =>
    app.post(`/api/projects/:id/make/${name}`, async (req, reply) => {
      run(reels, project(req.params))
      return reply.code(204).send()
    })
  act('cancel', (r, id) => r.cancel(id))
  act('go', (r, id) => r.goOn(id))
  act('again', (r, id) => r.again(id))
}
