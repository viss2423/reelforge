import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isolatedShots, ShotProcessError } from '../../src/ai/shots/isolated.ts'
const { spawn, killTree } = vi.hoisted(() => ({
  spawn: vi.fn<() => EventEmitter>(),
  killTree: vi.fn<(child: EventEmitter) => void>(),
}))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('../../src/media/kill.ts', () => ({ killTree }))

const options = { file: 'camera.mp4', model: 'shots.onnx', ffmpeg: 'ffmpeg' }
function start() {
  const worker = Object.assign(new EventEmitter(), {
    send: vi.fn<(payload: unknown) => void>(),
    kill: vi.fn<(signal: string) => void>(),
    exitCode: null,
    signalCode: null,
  })
  spawn.mockReturnValue(worker)
  return { worker, task: isolatedShots(options) }
}
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('keeps a completed result even when DirectML teardown stalls', async () => {
  const { worker, task } = start()
  const result = { cuts: [4000000], frames: 240, fps: 24, provider: 'dml' }
  worker.emit('message', { result })
  vi.advanceTimersByTime(1000)
  expect(worker.kill).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1100)
  expect(worker.kill).toHaveBeenCalledWith('SIGKILL')
  worker.emit('close', null)
  await expect(task).resolves.toEqual(result)
  expect(vi.getTimerCount()).toBe(0)
})
it('refreshes the stall timer on progress and reaps an unresponsive process if tree shutdown fails', async () => {
  const { worker, task } = start()
  vi.advanceTimersByTime(20000)
  worker.emit('message', { time: 6000000 })
  vi.advanceTimersByTime(20000)
  expect(killTree).not.toHaveBeenCalled()
  vi.advanceTimersByTime(10000)
  expect(killTree).toHaveBeenCalledWith(worker)
  vi.advanceTimersByTime(2100)
  expect(worker.kill).toHaveBeenCalledOnce()
  worker.emit('close', null)
  await expect(task).rejects.toBeInstanceOf(ShotProcessError)
})
it('cancels both timers on normal shutdown', async () => {
  const { worker, task } = start()
  worker.emit('message', { error: 'model missing' })
  worker.emit('close', 0)
  await expect(task).rejects.toThrow('model missing')
  vi.advanceTimersByTime(50000)
  expect(worker.kill).not.toHaveBeenCalled()
  expect(killTree).not.toHaveBeenCalled()
})
