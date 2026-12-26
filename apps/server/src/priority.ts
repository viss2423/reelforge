/**
 * How soon Windows serves a program's disk accesses and how long it keeps its memory. The task
 * scheduler starts its programs with both of them low, everything they start inherits that, and
 * the processor priority (os.setPriority) does not change it: on a computer busy with other work
 * the app then waits behind everything else. So the server asks for the usual at its start, and
 * work nobody waits for gives it back.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

/** PROCESSINFOCLASS: ProcessIoPriority, ProcessPagePriority. */
const DISK = 33
const MEMORY = 39
const USUAL = { disk: 2, memory: 5 }
/** What the task scheduler gives. */
const LOW = { disk: 1, memory: 2 }
const THIS_PROCESS = 0xffff_ffff_ffff_ffffn
const PROCESS_SET_INFORMATION = 0x0200

type Native = (...args: unknown[]) => unknown
/** The part of node:ffi used here (experimental: it may be missing or change). */
interface Ffi {
  dlopen: (
    file: string,
    functions: Record<string, { arguments: string[]; return: string }>,
  ) => { functions: Record<string, Native> }
}

let native: { set: Native; open: Native; close: Native } | undefined

const load = (): NonNullable<typeof native> => {
  if (native) return native
  const ffi = process.getBuiltinModule('node:ffi') as unknown as Ffi | undefined
  if (!ffi) throw new Error('this Node has no node:ffi')
  const nt = ffi.dlopen('ntdll.dll', {
    NtSetInformationProcess: { arguments: ['pointer', 'i32', 'pointer', 'u32'], return: 'i32' },
  }).functions
  const kernel = ffi.dlopen('kernel32.dll', {
    OpenProcess: { arguments: ['u32', 'i32', 'u32'], return: 'pointer' },
    CloseHandle: { arguments: ['pointer'], return: 'i32' },
  }).functions
  native = {
    set: nt.NtSetInformationProcess!,
    open: kernel.OpenProcess!,
    close: kernel.CloseHandle!,
  }
  return native
}

const give = (process: bigint, to: typeof USUAL): void => {
  const { set } = load()
  for (const [what, value] of [
    [DISK, to.disk],
    [MEMORY, to.memory],
  ] as const) {
    const v = Buffer.alloc(4)
    v.writeInt32LE(value)
    const status = Number(set(process, what, v, v.length))
    if (status !== 0) throw new Error(`Windows refused it (0x${(status >>> 0).toString(16)})`)
  }
}

/** This process and all it starts from now on. Returns what went wrong; the app runs without it. */
export const askForUsualPriority = (): string | undefined => {
  if (process.platform !== 'win32') return undefined
  try {
    give(THIS_PROCESS, USUAL)
    return undefined
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

const waitedFor = new AsyncLocalStorage<boolean>()

/**
 * Runs work and says whether somebody waits for it. Say it for both: whatever work starts later,
 * such as the next job, would go on with its answer.
 */
export const runWork = <T>(somebodyWaits: boolean, work: () => T): T =>
  waitedFor.run(somebodyWaits, work)

export const somebodyWaits = (): boolean => waitedFor.getStore() ?? true

/** For a program just started: gives way when it belongs to work nobody waits for. */
export const giveWay = (pid: number | undefined): void => {
  if (process.platform !== 'win32' || pid === undefined || somebodyWaits()) return
  try {
    const { open, close } = load()
    const handle = open(PROCESS_SET_INFORMATION, 0, pid) as bigint
    if (!handle) return
    try {
      give(handle, LOW)
    } finally {
      close(handle)
    }
  } catch {
    // Then it runs like the rest of the app.
  }
}
