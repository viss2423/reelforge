/**
 * Reel chat history, stored per project on the host (so it survives reloads and follows
 * the creator between phone and laptop). The editor does the editing; the host keeps the
 * messages, each assistant turn's change list and the patches that undo it.
 *
 *   GET    /api/projects/:id/chat              → { messages }
 *   POST   /api/projects/:id/chat              { messages: [...] } → { messages } (stored)
 *   PATCH  /api/projects/:id/chat/:messageId   { undone?, changes?, text? } → message
 *   DELETE /api/projects/:id/chat              → 204 (clears the conversation)
 */
import { ChatMessage, ChatMessageInput, newId } from '@reelforge/core'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { type AppDeps, parse } from '../deps.ts'
import { notFound } from '../errors.ts'

const IdParams = z.object({ id: z.string().min(1).max(64) })
const MessageParams = IdParams.extend({ messageId: z.string().min(1).max(64) })
const AppendBody = z.object({ messages: z.array(ChatMessageInput).min(1).max(10) })
const PatchBody = z.object({
  undone: z.boolean().optional(),
  text: z.string().max(2000).optional(),
  changes: z.array(z.string().max(300)).max(40).optional(),
})

/** Longest conversation kept per project (oldest messages are dropped from the reply). */
export const CHAT_LIMIT = 400

export const chatRoutes = (app: FastifyInstance, deps: AppDeps): void => {
  const { store } = deps
  const ensureProject = (id: string): void => {
    if (!store.getProject(id)) throw notFound('project')
  }

  app.get('/api/projects/:id/chat', async (req) => {
    const { id } = parse(IdParams, req.params)
    ensureProject(id)
    return { messages: store.listChat(id).slice(-CHAT_LIMIT) }
  })

  // Undo patches can be large (a whole main track): allow a few MiB per turn.
  app.post('/api/projects/:id/chat', { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    ensureProject(id)
    const body = parse(AppendBody, req.body)
    const now = new Date().toISOString()
    const stored = body.messages.map((m) => {
      const msg = ChatMessage.parse({ ...m, id: m.id ?? newId('m'), createdAt: m.createdAt ?? now })
      // Re-sending a message (a retry after a dropped connection) updates it in place.
      if (!store.putChat(id, msg)) store.addChat(id, msg)
      return msg
    })
    return reply.code(201).send({ messages: stored })
  })

  app.patch('/api/projects/:id/chat/:messageId', async (req) => {
    const { id, messageId } = parse(MessageParams, req.params)
    const patch = parse(PatchBody, req.body)
    const cur = store.getChat(id, messageId)
    if (!cur) throw notFound('message')
    const next = ChatMessage.parse({ ...cur, ...patch })
    store.putChat(id, next)
    return next
  })

  app.delete('/api/projects/:id/chat', async (req, reply) => {
    const { id } = parse(IdParams, req.params)
    ensureProject(id)
    store.clearChat(id)
    return reply.code(204).send()
  })
}
