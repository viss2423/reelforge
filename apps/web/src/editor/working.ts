/**
 * What the app is doing to the open reel. While it is at it the picture says so and Play is
 * off: a half-made reel would play without its song or change under the viewer.
 */
import { useEffect } from 'react'
import { editorStore, type Working } from '@/state/editorStore.ts'
import { lostClips } from '@/state/imports.ts'
import { uploadsStore } from '@/state/uploads.ts'
import { cancelChat, chatStore } from './chat/chat.ts'
import { pendingAutoEdit } from './panels/ai/autoedit/session.ts'
import { mainMediaClips } from './panels/model/draft.ts'
import { aiTasks, type AiTaskId } from './panels/ai/tasks.ts'

/** These leave the reel as it is. */
const ASIDE: ReadonlySet<AiTaskId> = new Set(['copy', 'shorts', 'highlights'])

const whole = (v: number): number => Math.floor(Math.min(1, Math.max(0, v)) * 100) / 100

export const workingOn = (projectId: string): Working | null => {
  for (const t of Object.values(aiTasks.store.getState().tasks))
    if (t?.status === 'running' && t.projectId === projectId && !ASIDE.has(t.id))
      return {
        message: t.message.replace(/…$/, ''),
        progress: whole(t.progress),
        cancel: () => aiTasks.cancel(t.id),
      }
  const chat = chatStore.getState()
  if (chat.projectId === projectId && chat.busy && !chat.busy.saving)
    return { message: chat.busy.message, progress: whole(chat.busy.progress), cancel: cancelChat }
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
