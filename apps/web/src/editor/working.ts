/**
 * What the app is doing to the open reel. While it is at it the picture says so and Play is
 * off: a half-made reel would play without its song or change under the viewer.
 */
import type { Project } from '@reelforge/core'
import { useEffect } from 'react'
import { onConnection, outOfReach } from '@/state/connection.ts'
import { editorStore, type Working } from '@/state/editorStore.ts'
import { lostClips } from '@/state/imports.ts'
import { isBehind, reelOf, reelsStore, timeLeft } from '@/state/reels.ts'
import { uploadsStore } from '@/state/uploads.ts'
import { cancelChat, chatStore } from './chat/chat.ts'
import { pendingAutoEdit } from './panels/ai/autoedit/session.ts'
import { mainMediaClips } from './panels/model/draft.ts'
import { aiTasks, type AiTaskId } from './panels/ai/tasks.ts'

/** These leave the reel as it is. */
const ASIDE: ReadonlySet<AiTaskId> = new Set(['copy', 'shorts', 'highlights'])

const whole = (v: number): number => Math.floor(Math.min(1, Math.max(0, v)) * 100) / 100

/** The host does it: how long it takes, and that nobody has to stay. */
const away = (projectId: string): Pick<Working, 'detail' | 'note'> => {
  const s = reelOf(projectId)
  if (s?.state !== 'working') return {}
  const detail = timeLeft(s)
  return { ...(detail ? { detail } : {}), note: 'You can close the app' }
}

/** Out of reach, or with edits that are not sent yet: what is open can be worked with. */
const busyHere = (project: Project): boolean => {
  const { status } = editorStore.getState().sync
  const waiting = status !== 'saved' && status !== 'idle'
  return mainMediaClips(project).length > 0 && (waiting || outOfReach())
}

/** Files on their way to a reel the host makes: only the open app can send them. */
const sending = (projectId: string): Working | null => {
  const reel = reelOf(projectId)
  if (reel?.state === 'working') return { message: reel.message, progress: 0, ...away(projectId) }
  // Never an empty reel without a word, whatever news got lost on the way.
  const { project } = editorStore.getState()
  if (project?.id === projectId && isBehind(project) && !busyHere(project))
    return { message: 'Opening your reel', progress: 0 }
  if (reel?.state !== 'waiting') return null
  const mine = uploadsStore
    .getState()
    .tasks.filter((t) => t.projectId === projectId && t.slot !== undefined)
  const open = mine.filter((t) => t.status === 'queued' || t.status === 'uploading')
  if (!open.length) return null
  const all = mine.filter((t) => t.status !== 'cancelled')
  const size = all.reduce((n, t) => n + t.size, 0)
  const sent = all.reduce((n, t) => n + Math.min(t.loaded, t.size), 0)
  return {
    message: outOfReach() ? 'No connection' : 'Keep the app open',
    detail: `${all.length - open.length} of ${all.length} sent`,
    progress: whole(size ? sent / size : 0),
  }
}

export const workingOn = (projectId: string): Working | null => {
  for (const t of Object.values(aiTasks.store.getState().tasks))
    if (t?.status === 'running' && t.projectId === projectId && !ASIDE.has(t.id))
      return {
        message: t.message.replace(/…$/, ''),
        progress: whole(t.progress),
        ...(t.id === 'autoedit' ? away(projectId) : {}),
        cancel: () => aiTasks.cancel(t.id),
      }
  const chat = chatStore.getState()
  if (chat.projectId === projectId && chat.busy && !chat.busy.saving)
    return { message: chat.busy.message, progress: whole(chat.busy.progress), cancel: cancelChat }
  const host = sending(projectId)
  if (host) return host
  // Clips still arriving for a reel that is edited as soon as they are in. (Clips that got
  // lost wait for the creator, who may want to see the others meanwhile.)
  if (!pendingAutoEdit(projectId) || lostClips(projectId) > 0) return null
  const open = uploadsStore
    .getState()
    .tasks.filter((t) => t.projectId === projectId && t.addToTimeline && t.status !== 'cancelled')
  if (open.some((t) => t.status === 'error')) return null
  if (open.some((t) => !t.inserted)) {
    const size = open.reduce((n, t) => n + t.size, 0)
    const sent = open.reduce((n, t) => n + Math.min(t.loaded, t.size), 0)
    return { message: 'Adding your clips', progress: whole(size ? sent / size : 0) }
  }
  const { project } = editorStore.getState()
  return project?.id === projectId && mainMediaClips(project).length
    ? { message: 'Getting ready', progress: 0 }
    : null
}

export const watchWorking = (projectId: string): (() => void) => {
  const check = () => editorStore.getState().setWorking(workingOn(projectId))
  check()
  const offs = [
    aiTasks.store.subscribe(check),
    chatStore.subscribe(check),
    uploadsStore.subscribe(check),
    reelsStore.subscribe(check),
    onConnection(check),
    editorStore.subscribe((s, prev) => {
      if (s.project !== prev.project) check()
    }),
  ]
  return () => {
    for (const off of offs) off()
    editorStore.getState().setWorking(null)
  }
}

export const useWorking = (projectId: string): void =>
  useEffect(() => watchWorking(projectId), [projectId])
