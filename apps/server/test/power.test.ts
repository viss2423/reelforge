import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { onMains } from '../src/power.ts'
import { makeTempDir } from './ai/helpers.ts'

const says = (answer: string) => async () => answer

describe('onMains', () => {
  it('reads the answer of Windows and macOS, and takes no answer for mains', async () => {
    expect(await onMains('win32', says('Offline\r\n'))).toBe(false)
    expect(await onMains('win32', says('Online\r\n'))).toBe(true)
    expect(await onMains('win32', says('Unknown\r\n'))).toBe(true)
    expect(await onMains('win32', says(''))).toBe(true)
    expect(await onMains('darwin', says("Now drawing from 'Battery Power'"))).toBe(false)
    expect(await onMains('darwin', says("Now drawing from 'AC Power'"))).toBe(true)
  })

  it('reads the supplies of a Linux host', async () => {
    const tmp = makeTempDir('rf-power-')
    const supply = (host: string, name: string, files: Record<string, string>): void => {
      const dir = path.join(tmp.dir, host, name)
      mkdirSync(dir, { recursive: true })
      for (const [f, text] of Object.entries(files)) writeFileSync(path.join(dir, f), `${text}\n`)
    }
    try {
      supply('away', 'AC', { type: 'Mains', online: '0' })
      supply('away', 'BAT0', { type: 'Battery', status: 'Discharging' })
      supply('desk', 'AC', { type: 'Mains', online: '1' })
      supply('desk', 'BAT0', { type: 'Battery', status: 'Discharging' })
      supply('tower', 'mouse', { type: 'Battery', status: 'Discharging', scope: 'Device' })
      const at = (host: string) => onMains('linux', undefined, path.join(tmp.dir, host))
      expect(await at('away')).toBe(false)
      expect(await at('desk')).toBe(true)
      expect(await at('tower')).toBe(true)
      expect(await at('none')).toBe(true)
    } finally {
      tmp.cleanup()
    }
  })
})
