/**
 * Extraction of pinned tar archives (`PinnedFile.extract`): members are extracted flat into
 * the target folder through a staging dir, each verified against its pinned SHA-256, then
 * renamed into place. Already-present files with the right hash are left alone.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { sha256File } from './download.ts'
import type { PinnedFile } from './manifest.ts'

const run = promisify(execFile)

/** System tar (bsdtar on Windows 10+; Git Bash's GNU tar mangles drive letters). */
const tarBin = (): string =>
  process.platform === 'win32'
    ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar'

/** Extracts and verifies `file.extract` members; returns how many were (re)written. */
export const extractPinned = async (dataDir: string, file: PinnedFile): Promise<number> => {
  const x = file.extract
  if (!x) return 0
  const dir = path.join(dataDir, x.dir)
  const members = Object.entries(x.files)
  const missing: Array<[string, string]> = []
  for (const [member, sha] of members) {
    const dest = path.join(dir, path.posix.basename(member))
    if (!existsSync(dest) || (await sha256File(dest)) !== sha) missing.push([member, sha])
  }
  if (!missing.length) return 0
  await mkdir(dir, { recursive: true })
  const staging = await mkdtemp(path.join(dir, '.extract-'))
  try {
    await run(
      tarBin(),
      ['-xf', path.join(dataDir, file.dest), '-C', staging, ...missing.map(([m]) => m)],
      {
        windowsHide: true,
        maxBuffer: 8 << 20,
      },
    )
    for (const [member, sha] of missing) {
      const src = path.join(staging, ...member.split('/'))
      const got = await sha256File(src)
      if (got !== sha) throw new Error(`${member}: sha256 ${got} does not match the pinned ${sha}`)
      await rename(src, path.join(dir, path.posix.basename(member)))
    }
    return missing.length
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
