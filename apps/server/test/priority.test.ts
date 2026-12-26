/** Disk and memory priority (src/priority.ts), read back from Windows. */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const src = (file: string): string =>
  JSON.stringify(pathToFileURL(path.join(import.meta.dirname, '..', 'src', file)).href)

/** `own()` and `of(pid)` say "disk memory"; `low()` puts this process where the scheduler does. */
const NATIVE = `
  const ffi = process.getBuiltinModule('node:ffi')
  const nt = ffi.dlopen('ntdll.dll', {
    NtSetInformationProcess: { arguments: ['pointer', 'i32', 'pointer', 'u32'], return: 'i32' },
    NtQueryInformationProcess: { arguments: ['pointer', 'i32', 'pointer', 'u32', 'pointer'], return: 'i32' },
  }).functions
  const { OpenProcess } = ffi.dlopen('kernel32.dll', {
    OpenProcess: { arguments: ['u32', 'i32', 'u32'], return: 'pointer' },
  }).functions
  const SELF = 0xffffffffffffffffn
  const read = (h) => [33, 39].map((what) => {
    const v = Buffer.alloc(4)
    nt.NtQueryInformationProcess(h, what, v, 4, Buffer.alloc(4))
    return v.readInt32LE()
  }).join(' ')
  const own = () => read(SELF)
  const of = (pid) => read(OpenProcess(0x1000, 0, pid))
  const low = () => [[33, 1], [39, 2]].forEach(([what, value]) => {
    const v = Buffer.alloc(4)
    v.writeInt32LE(value)
    nt.NtSetInformationProcess(SELF, what, v, 4)
  })`

const node = async (script: string, ...args: string[]): Promise<string[]> => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [...args, ...(args.length ? [] : ['--input-type=module', '-e', script])],
    { env: { ...process.env, NODE_OPTIONS: '' } },
  )
  return stdout.trim().split(/\r?\n/)
}

const windows = process.platform === 'win32'

it.runIf(windows)(
  'the server has the usual disk and memory priority before it loads',
  async () => {
    const watch = `${NATIVE}
    import { registerHooks } from 'node:module'
    low()
    console.log('launcher', own())
    registerHooks({
      load(url, context, next) {
        if (url.endsWith('/src/config.ts')) { console.log('server', own()); process.exit(0) }
        return next(url, context)
      },
    })`
    expect(
      await node(
        '',
        '--import',
        `data:text/javascript,${encodeURIComponent(watch)}`,
        path.join(import.meta.dirname, '..', 'src', 'index.ts'),
      ),
    ).toEqual(['launcher 1 2', 'server 2 5'])
  },
  60_000,
)

it.runIf(windows)(
  'only what nobody waits for gives way, in both ways of starting one',
  async () => {
    const script = `${NATIVE}
    import { runWork } from ${src('priority.ts')}
    import { run as media } from ${src('media/ffmpeg.ts')}
    import { run as ai } from ${src('ai/proc.ts')}
    // The program started says its own once it has had time to be moved.
    const say = ['-e', ${JSON.stringify(NATIVE)} + ';setTimeout(() => console.log(own()), 700)']
    const asked = async () => {
      const a = (await media(process.execPath, say, { captureStdout: true })).stdout.toString().trim()
      let b = ''
      await ai(process.execPath, say, { onStdoutData: (d) => (b += d) })
      return a + ', ' + b.trim()
    }
    console.log('waited for', await asked())
    console.log('unhurried', await runWork(false, asked))
    console.log('afterwards', await asked(), 'itself', own())`
    expect(await node(script)).toEqual([
      'waited for 2 5, 2 5',
      'unhurried 1 2, 1 2',
      'afterwards 2 5, 2 5 itself 2 5',
    ])
  },
  60_000,
)
