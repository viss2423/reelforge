/**
 * Whether a program does anything: it may be silent for a minute and work, or hang for ever.
 *
 * Asked only after a long silence, since on Windows the answer comes from a program of its own.
 * Like in kill.ts the process can be a package manager's shim, with the real one started by it.
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

interface Row {
  id: number
  parent: number
  /** Processor time in 100 ns, and bytes read. */
  cpu: number
  read: number
}

/** A process and all it started, in one number that only grows: 1 is 10 ms or 100 kB. Pure. */
export const workOf = (pid: number, rows: readonly Row[]): number | undefined => {
  const tree = new Set([pid])
  // (A parent can come after its child in the list.)
  for (let n = 0; n !== tree.size;) {
    n = tree.size
    for (const r of rows) if (tree.has(r.parent)) tree.add(r.id)
  }
  const mine = rows.filter((r) => tree.has(r.id))
  if (!mine.length) return undefined
  return mine.reduce((n, r) => n + r.cpu / 1e5 + r.read / 1e5, 0)
}

const ASK =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, " +
  '$_.ParentProcessId, ($_.KernelModeTime + $_.UserModeTime), $_.ReadTransferCount }'

/** Undefined when the system does not say. */
export const workDone = async (pid: number): Promise<number | undefined> => {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', ASK],
        {
          windowsHide: true,
          maxBuffer: 4 << 20,
          timeout: 60_000,
        },
      )
      const rows = stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(' ').map(Number))
        .map(([id = 0, parent = 0, cpu = 0, read = 0]) => ({ id, parent, cpu, read }))
      return workOf(pid, rows)
    }
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8')
    // After the name, which can hold spaces: state, ppid, …, utime and stime as 12th and 13th.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const io = await readFile(`/proc/${pid}/io`, 'utf8').catch(() => '')
    return Number(f[11]) + Number(f[12]) + Number(/rchar: (\d+)/.exec(io)?.[1] ?? 0) / 1e5
  } catch {
    return undefined
  }
}
