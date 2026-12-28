/**
 * Exports whose progress the user is looking at right now (the open Export dialog). The
 * global "Export ready" toast skips them: the dialog already shows the result, and on phones
 * a toast there landed on top of the sheet's title.
 */
const watched = new Map<string, { doneOnly: boolean }>()
const seen = new Set<string>()

/** Marks `jobId` as on screen; returns the undo. `doneOnly`: a failure is not shown there. */
export const watchExport = (jobId: string, doneOnly = false): (() => void) => {
  watched.set(jobId, { doneOnly })
  seen.add(jobId)
  return () => {
    watched.delete(jobId)
  }
}

export const isExportWatched = (jobId: string, failed = false): boolean => {
  const w = watched.get(jobId)
  return !!w && !(failed && w.doneOnly)
}

/** Looked at on this device since the app was opened: whoever did waits for the video here. */
export const wasExportWatched = (jobId: string): boolean => seen.has(jobId)
