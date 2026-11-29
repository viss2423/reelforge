import { describe, expect, it } from 'vitest'
import { isExportWatched, watchExport } from '@/exports/watch.ts'

describe('watched exports (no "Export ready" toast over the open dialog)', () => {
  it('is watched only while the dialog shows it', () => {
    expect(isExportWatched('j1')).toBe(false)
    const stop = watchExport('j1')
    expect(isExportWatched('j1')).toBe(true)
    expect(isExportWatched('j2')).toBe(false)
    stop()
    expect(isExportWatched('j1')).toBe(false)
  })
})
