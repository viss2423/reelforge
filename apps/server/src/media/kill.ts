/**
 * Kills a child process AND everything it started.
 *
 * On Windows `child.kill()` is TerminateProcess on that one PID. When the binary is a
 * package-manager shim (Chocolatey's `C:\ProgramData\chocolatey\bin\ffmpeg.exe`, Scoop's
 * shims), the PID is the shim and the real ffmpeg.exe is its child: killing the shim leaves
 * ffmpeg running, still holding the inherited stdout/stderr pipes, so the child's `close`
 * event never fires and an aborted job hangs. `taskkill /t` takes the whole tree down.
 * Elsewhere shims are scripts that `exec` the binary, so SIGKILL on the PID is enough.
 */
import { spawn, type ChildProcess } from 'node:child_process'

export const killTree = (child: ChildProcess): void => {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid !== undefined) {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    }).on('error', () => child.kill('SIGKILL'))
  } else {
    child.kill('SIGKILL')
  }
}
