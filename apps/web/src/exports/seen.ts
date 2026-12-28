/** Finished videos that were shown on this device: they are not offered a second time. */
const KEY = 'rf:videos-seen'
const MAX = 50

const read = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export const wasVideoSeen = (jobId: string): boolean => read().includes(jobId)

export const setVideoSeen = (jobId: string): void => {
  const ids = read()
  if (ids.includes(jobId)) return
  try {
    localStorage.setItem(KEY, JSON.stringify([jobId, ...ids].slice(0, MAX)))
  } catch {
    // Full or not allowed: it is offered once more.
  }
}
