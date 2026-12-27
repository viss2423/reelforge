/**
 * Windows' task scheduler starts its programs with low disk and memory priority, and every program
 * they start inherits both: on a busy computer a save then waits for the disk behind everything
 * else. Node can only change the processor's priority, so this asks Windows itself.
 */
const DISK = 33 // ProcessIoPriority
const MEMORY = 39 // ProcessPagePriority
/** What a program has that is started by hand. */
const NORMAL = { disk: 2, memory: 5 }
const LOW_DISK = 1
const OWN = 0xffff_ffff_ffff_ffffn // GetCurrentProcess()
const SET_AND_QUERY = 0x1200 // PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION

function open() {
  const { dlopen } = process.getBuiltinModule('node:ffi')
  const about = ['pointer', 'int32', 'buffer', 'uint32'] as const
  const nt = dlopen('ntdll.dll', {
    NtSetInformationProcess: { arguments: [...about], return: 'int32' },
    NtQueryInformationProcess: { arguments: [...about, 'pointer'], return: 'int32' },
  }).functions
  const kernel = dlopen('kernel32.dll', {
    OpenProcess: { arguments: ['uint32', 'int32', 'uint32'], return: 'pointer' },
    CloseHandle: { arguments: ['pointer'], return: 'int32' },
  }).functions
  const value = Buffer.alloc(4)
  return {
    get: (process: bigint, what: number): number => {
      const status = nt.NtQueryInformationProcess(process, what, value, 4, 0n)
      if (status !== 0) throw new Error(`NtQueryInformationProcess ${what}: ${status}`)
      return value.readInt32LE()
    },
    set: (process: bigint, what: number, to: number): void => {
      value.writeInt32LE(to)
      const status = nt.NtSetInformationProcess(process, what, value, 4)
      if (status !== 0) throw new Error(`NtSetInformationProcess ${what}: ${status}`)
    },
    of: (pid: number): bigint => kernel.OpenProcess(SET_AND_QUERY, 0, pid),
    close: (process: bigint): unknown => kernel.CloseHandle(process),
  }
}
let windows: ReturnType<typeof open> | undefined

/**
 * Gives this process, and all it starts from now on, normal disk and memory priority. Throws when
 * that is not possible: everything works then, only slower while the disk is busy.
 */
export function normalDisk(): void {
  if (process.platform !== 'win32') return
  windows ??= open()
  for (const [what, to] of [
    [DISK, NORMAL.disk],
    [MEMORY, NORMAL.memory],
  ] as const)
    if (windows.get(OWN, what) < to) windows.set(OWN, what, to)
}

/** Lets a program that nobody waits for go to the disk after all others. */
export function lowDisk(pid: number): void {
  if (process.platform !== 'win32') return
  try {
    windows ??= open()
    const program = windows.of(pid)
    if (!program) return
    try {
      windows.set(program, DISK, LOW_DISK)
    } finally {
      windows.close(program)
    }
  } catch {
    // It has ended already, or this Node cannot: as fast as the others.
  }
}

/** The disk and memory priority of a program (Windows). */
export function diskPriority(pid = process.pid): { disk: number; memory: number } {
  windows ??= open()
  const program = windows.of(pid)
  try {
    return { disk: windows.get(program, DISK), memory: windows.get(program, MEMORY) }
  } finally {
    windows.close(program)
  }
}
