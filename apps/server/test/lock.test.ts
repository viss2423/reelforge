/** One at a time, for as long as the process lives. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { takeLock, waitForLock } from '../src/lock.ts'

it('is kept until it is let go, also by one who does not keep what it returns', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rf-lock-'))
  const file = path.join(dir, 'keeper.lock')
  try {
    // As the keeper does. (Node closes a database that nobody can reach any more, and this one
    // was let go of by the first clean-up of memory.)
    await waitForLock(file, 0)
    setFlagsFromString('--expose-gc')
    const collect = runInNewContext('gc') as () => void
    for (let i = 0; i < 5; i++) {
      collect()
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(takeLock(file)).toBeUndefined()
    const other = takeLock(path.join(dir, 'other.lock'))
    expect(takeLock(path.join(dir, 'other.lock'))).toBeUndefined()
    other!()
    const again = takeLock(path.join(dir, 'other.lock'))
    expect(again).toBeDefined()
    again!()
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})
