/** scripts/windows/update.ps1 beside a small server, as the scheduled task runs it (Windows). */
import { execFile } from 'node:child_process'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { createCa, issueLeaf } from '../src/net/certs.ts'

const UPDATE = path.resolve(import.meta.dirname, '../../../scripts/windows/update.ps1')

export interface Running {
  /** Changed at will: what the app says of itself. */
  says: { sha: string; idle: boolean; seen: number }
  update: (...args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>
  close: () => void
}

export const runningApp = async (data: string, sha: string): Promise<Running> => {
  const says = { sha, idle: true, seen: 3600 }
  const ca = await createCa('test')
  const tls = await issueLeaf(ca, { dns: ['localhost'], ips: ['127.0.0.1'] })
  const app = createServer(tls, (_, res) => {
    const { sha: build, ...rest } = says
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({ ok: true, ...rest, updates: { enabled: true }, build: { sha: build } }),
    )
  })
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r))
  const port = String((app.address() as AddressInfo).port)
  const fixed = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', UPDATE, '-DataDir', data]
  return {
    says,
    update: async (...args) => {
      const all = [...fixed, '-HttpsPort', port, '-NodePath', process.execPath, ...args]
      try {
        return { ...(await promisify(execFile)('powershell', all)), code: 0 }
      } catch (err) {
        const { stdout, stderr, code } = err as { stdout: string; stderr: string; code: number }
        return { stdout, stderr, code }
      }
    },
    close: () => {
      app.close()
      app.closeAllConnections()
    },
  }
}
