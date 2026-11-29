/**
 * Exports whose progress the user is looking at right now (the open Export dialog). The
 * global "Export ready" toast skips them: the dialog already shows the result, and on phones
 * a toast there landed on top of the sheet's title.
 */
const watched = new Set<string>()

/** Marks `jobId` as on screen; returns the undo. */
export const watchExport = (jobId: string): (() => void) => {
  watched.add(jobId)
  return () => {
    watched.delete(jobId)
  }
}

export const isExportWatched = (jobId: string): boolean => watched.has(jobId)
