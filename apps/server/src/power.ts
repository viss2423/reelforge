/**
 * Is the host on mains power? Work nobody waits for is left for later when a laptop runs on its
 * battery. A host that cannot tell (a desktop, a container) counts as on mains.
 */
import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

const WINDOWS_ASK =
  'Add-Type -AssemblyName System.Windows.Forms;' +
  '[System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus'

const ask = (bin: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: 20_000 }, (err, out) =>
      resolve(err ? '' : out),
    )
  })

const linuxOnMains = async (dir: string): Promise<boolean> => {
  const read = (name: string, file: string): Promise<string> =>
    readFile(path.join(dir, name, file), 'utf8').then(
      (s) => s.trim(),
      () => '',
    )
  const supplies = await readdir(dir).catch(() => [] as string[])
  const states = await Promise.all(
    supplies.map(async (s) => ({
      type: await read(s, 'type'),
      online: await read(s, 'online'),
      status: await read(s, 'status'),
      scope: await read(s, 'scope'),
    })),
  )
  if (states.some((s) => s.type !== 'Battery' && s.online === '1')) return true
  // The battery of a mouse or a keyboard says nothing about the host.
  return !states.some(
    (s) => s.type === 'Battery' && s.scope !== 'Device' && s.status === 'Discharging',
  )
}

export const onMains = async (
  platform: NodeJS.Platform = process.platform,
  run: (bin: string, args: string[]) => Promise<string> = ask,
  linuxDir = '/sys/class/power_supply',
): Promise<boolean> => {
  if (platform === 'win32') {
    const shell = path.win32.join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    )
    const said = await run(shell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ASK])
    return said.trim() !== 'Offline'
  }
  if (platform === 'darwin')
    return !(await run('/usr/bin/pmset', ['-g', 'batt'])).includes("'Battery Power'")
  return linuxOnMains(linuxDir)
}
