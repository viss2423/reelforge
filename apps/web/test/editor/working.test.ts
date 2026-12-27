/** While the app works on the open reel it says so, and the reel does not play. */
import { beforeEach, expect, it } from 'vitest'
import { chatStore, resetChatForTests } from '@/editor/chat/chat.ts'
import { queueAutoEdit } from '@/editor/panels/ai/autoedit/session.ts'
import { aiTasks, type AiTaskId } from '@/editor/panels/ai/tasks.ts'
import { watchWorking, workingOn } from '@/editor/working.ts'
import { editorStore } from '@/state/editorStore.ts'
import { noteReel, reelsStore } from '@/state/reels.ts'
import { resetUploadsForTests, uploadsStore, type UploadTask } from '@/state/uploads.ts'
import { makeProject, videoClip } from '../fixtures.ts'

const s = () => editorStore.getState()
beforeEach(() => {
  resetChatForTests()
  resetUploadsForTests()
  aiTasks.store.setState({ tasks: {} })
  s().load(makeProject({ id: 'p1' }), [])
  s().setWorking(null)
})
const task = (id: AiTaskId, projectId = 'p1') =>
  aiTasks.store.setState({
    tasks: {
      [id]: { id, projectId, label: 'x', status: 'running', progress: 0.414, message: 'Cutting…' },
    },
  })

it('stops the reel and refuses Play until the edit is done', () => {
  const off = watchWorking('p1')
  s().setPlaying(true)
  expect(s().playing).toBe(true)
  task('autoedit')
  expect(s().working).toMatchObject({ message: 'Cutting', progress: 0.41 })
  expect(s().playing).toBe(false)
  s().setPlaying(true)
  s().togglePlaying()
  expect(s().playing).toBe(false)
  aiTasks.store.setState({ tasks: {} })
  expect(s().working).toBeNull()
  s().togglePlaying()
  expect(s().playing).toBe(true)
  off()
})

it('says nothing about work that leaves this reel as it is', () => {
  for (const id of ['copy', 'shorts', 'highlights'] as const) {
    task(id)
    expect(workingOn('p1')).toBeNull()
  }
  task('autoedit', 'another')
  expect(workingOn('p1')).toBeNull()
})

it('counts a request in the chat, until its edit is on the reel', () => {
  chatStore.setState({
    projectId: 'p1',
    busy: { text: 'x', message: 'Finding a song', progress: 0.5 },
  })
  expect(workingOn('p1')).toMatchObject({ message: 'Finding a song', progress: 0.5 })
  chatStore.setState({ busy: { text: 'x', message: 'Saving', progress: 1, saving: true } })
  expect(workingOn('p1')).toBeNull()
})

it('a finished reel that gets a late photo is played to its end', () => {
  const at = (o: object) =>
    noteReel({
      projectId: 'p1',
      run: 'r1',
      state: 'working',
      message: 'Adding the photo that arrived late',
      progress: 0.2,
      since: new Date().toISOString(),
      ...o,
    })
  // (Edited: there is more than clips in a row.)
  s().dispatch('Edit', (d) => void d.tracks[1]!.clips.push(videoClip(0, 1_000_000)))
  const off = watchWorking('p1')
  s().setPlaying(true)
  expect(s().playing).toBe(true)
  at({ adding: true })
  expect([s().working, s().playing]).toEqual([null, true])
  // The new version is ready before it is here.
  at({ state: 'ready', revision: s().project!.revision + 1 })
  expect([s().working, s().playing]).toEqual([null, true])
  // Stopped before that: it is said at once.
  s().setPlaying(false)
  expect(s().working).toMatchObject({ message: 'Opening your reel' })
  at({ adding: true })
  expect(s().working).toMatchObject({ message: 'Adding the photo that arrived late' })
  // Made anew it is another reel.
  reelsStore.setState({}, true)
  s().setWorking(null)
  s().setPlaying(true)
  at({ run: 'r2' })
  expect(s().playing).toBe(false)
  off()
  reelsStore.setState({}, true)
})

it('waits for the clips of a reel that is edited as soon as they are in', () => {
  const up = (o: Partial<UploadTask>): UploadTask => ({
    id: 'u',
    batchId: 'b',
    order: 0,
    name: 'a.jpg',
    size: 100,
    mime: 'image/jpeg',
    loaded: 0,
    status: 'uploading',
    projectId: 'p1',
    addToTimeline: true,
    inserted: false,
    ...o,
  })
  uploadsStore.setState({ tasks: [up({ loaded: 50 }), up({ id: 'v' })] })
  // Clips added by hand do not get in the way of watching the rest.
  expect(workingOn('p1')).toBeNull()
  queueAutoEdit('p1', { target: 10 } as never)
  expect(workingOn('p1')).toEqual({ message: 'Adding your clips', progress: 0.25 })
  // One failed: the creator decides, nothing is blocked.
  uploadsStore.setState({ tasks: [up({ status: 'error' }), up({ id: 'v' })] })
  expect(workingOn('p1')).toBeNull()
})

it('is over when the editor closes', () => {
  const off = watchWorking('p1')
  task('autoedit')
  off()
  expect(s().working).toBeNull()
})
