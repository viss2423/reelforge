/**
 * What the app is doing to the open reel. While it is at it the picture says so and Play is
 * off: a half-made reel would play without its song or change under the viewer.
 */
import { isUntouched, type Project } from '@reelforge/core'
import { useEffect } from 'react'
import { api } from '@/api/index.ts'
import { onConnection, outOfReach } from '@/state/connection.ts'
import { editorStore, type Working } from '@/state/editorStore.ts'
import { lostClips } from '@/state/imports.ts'
import { secondsLeft } from '@/lib/format.ts'
import { isBehind, noteReel, reelOf, reelsStore, timeLeft } from '@/state/reels.ts'
import { steadySeconds, uploadsStore } from '@/state/uploads.ts'
import { cancelChat, chatStore } from './chat/chat.ts'
import { pendingAutoEdit } from './panels/ai/autoedit/session.ts'
import { mainMediaClips } from './panels/model/draft.ts'
import { aiTasks, type AiTaskId } from './panels/ai/tasks.ts'

const GAP = 'Getting ready'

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

/** How long the host may take to say that it begins, once it has every file. */
export const GAP_MS = 15_000
/** Since when a reel has all its files. */
let sentAll: { projectId: string; at: number } | undefined

/** Files on their way to a reel the host makes: only the open app can send them. */
const sending = (projectId: string): Working | null => {
  const reel = reelOf(projectId)
  if (reel?.state !== 'waiting') sentAll = undefined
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
  const all = mine.filter((t) => t.status !== 'cancelled')
  // The last one is there, and the host has not said yet that it begins. It has a moment for that:
  // whatever went wrong then, Play is not held up by it.
  if (!open.length) {
    if (!all.length || all.some((t) => t.status !== 'done')) return null
    if (sentAll?.projectId !== projectId) sentAll = { projectId, at: Date.now() }
    return Date.now() - sentAll.at < GAP_MS ? { message: GAP, progress: 0 } : null
  }
  sentAll = undefined
  const size = all.reduce((n, t) => n + t.size, 0)
  const sent = all.reduce((n, t) => n + Math.min(t.loaded, t.size), 0)
  const left = steadySeconds(size - sent)
  const detail = outOfReach()
    ? `${all.length - open.length} of ${all.length} sent`
    : left && secondsLeft(left)
  return {
    message: outOfReach()
      ? 'No connection'
      : `Sending ${all.length - open.length + 1} of ${all.length}`,
    ...(detail ? { detail } : {}),
    note: 'Keep the app open until they are sent',
    progress: whole(size ? sent / size : 0),
  }
}

/** The making whose finished reel is being played while a clip that came late is added to it. */
let goesOn: string | undefined
/**
 * Nobody asked for that work, so it does not stop what is played: the reel with the late photo is
 * shown when this one stands (bindEngine.ts), and until then nothing is said over the picture.
 */
const addedAside = (projectId: string): boolean => {
  const { project, playing } = editorStore.getState()
  const reel = reelOf(projectId)
  if (!playing || !reel || project?.id !== projectId || isUntouched(project)) goesOn = undefined
  else if (reel.state === 'working') goesOn = reel.adding ? reel.run : undefined
  else if (
    reel.state !== 'ready' ||
    goesOn !== reel.run ||
    // Over: what is asked for from now on stops it again.
    (aiTasks.store.getState().tasks.autoedit?.status !== 'running' && !isBehind(project))
  )
    goesOn = undefined
  return goesOn !== undefined
}

export const workingOn = (projectId: string): Working | null => {
  const aside = addedAside(projectId)
  for (const t of Object.values(aiTasks.store.getState().tasks))
    if (
      t?.status === 'running' &&
      t.projectId === projectId &&
      !ASIDE.has(t.id) &&
      // (The host's work is followed as an Auto edit, host.ts.)
      !(aside && t.id === 'autoedit')
    )
      return {
        message: t.message.replace(/…$/, ''),
        progress: whole(t.progress),
        ...(t.id === 'autoedit' ? away(projectId) : {}),
        cancel: () => aiTasks.cancel(t.id),
      }
  const chat = chatStore.getState()
  if (chat.projectId === projectId && chat.busy && !chat.busy.saving)
    return { message: chat.busy.message, progress: whole(chat.busy.progress), cancel: cancelChat }
  if (aside) return null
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
    ? { message: GAP, progress: 0 }
    : null
}

export const watchWorking = (projectId: string): (() => void) => {
  let end: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    const now = workingOn(projectId)
    editorStore.getState().setWorking(now)
    if (now?.message !== GAP || !sentAll) {
      clearTimeout(end)
      end = undefined
    } else
      // The news can have got lost: ask, then say what is so.
      end ??= setTimeout(
        () => {
          end = undefined
          check()
          void api.reel(projectId).then(
            (s) => s && noteReel(s),
            () => undefined,
          )
        },
        Math.max(0, sentAll.at + GAP_MS - Date.now()),
      )
  }
  check()
  const offs = [
    aiTasks.store.subscribe(check),
    chatStore.subscribe(check),
    uploadsStore.subscribe(check),
    reelsStore.subscribe(check),
    onConnection(check),
    editorStore.subscribe((s, prev) => {
      if (s.project !== prev.project || (prev.playing && !s.playing)) check()
    }),
  ]
  return () => {
    clearTimeout(end)
    sentAll = undefined
    for (const off of offs) off()
    editorStore.getState().setWorking(null)
  }
}

export const useWorking = (projectId: string): void =>
  useEffect(() => watchWorking(projectId), [projectId])
