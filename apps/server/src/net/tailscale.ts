/**
 * Tailscale detection (`tailscale status --json`) for remote access away from home. The
 * result is cached briefly because /api/system may be polled by the settings screen.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { run } from '../media/ffmpeg.ts'
import { whichSync } from '../toolchain.ts'

export interface TailscaleStatus {
  installed: boolean
  running: boolean
  /** MagicDNS name without the trailing dot, e.g. "laptop.tail1234.ts.net". */
  dnsName?: string
  ips: string[]
  tailnet?: string
  /** Tailscale Funnel: public addresses, and what each hands its visitors on to. */
  funnels?: Funnel[]
  /** Other nodes of the tailnet (present when `status` listed any). */
  peers?: TailscalePeer[]
}

export interface Funnel {
  /** Public address, e.g. "https://laptop.tail1234.ts.net". */
  url: string
  /** e.g. "https+insecure://localhost:8443". */
  proxy: string
}

/** A tailnet peer as `tailscale status --json` describes it (the fields we use). */
export interface TailscalePeer {
  hostName?: string
  os?: string
  ips: string[]
  online: boolean
  /** Traffic in the last few minutes. */
  active: boolean
  /** Peer-to-peer endpoint ("ip:port") while the path is direct; absent when relayed/idle. */
  curAddr?: string
  /** Home DERP region code (e.g. "fra"): the relay used when there is no direct path. */
  relay?: string
  /** Peer relay endpoint, when Tailscale relays through another node of the tailnet. */
  peerRelay?: string
}

interface PeerJson {
  HostName?: string
  OS?: string
  TailscaleIPs?: string[]
  Online?: boolean
  Active?: boolean
  CurAddr?: string
  Relay?: string
  PeerRelay?: string
}

interface StatusJson {
  BackendState?: string
  Self?: { DNSName?: string; TailscaleIPs?: string[]; Online?: boolean }
  CurrentTailnet?: { Name?: string } | null
  Peer?: Record<string, PeerJson> | null
}

const parsePeer = (p: PeerJson): TailscalePeer => ({
  ...(p.HostName ? { hostName: p.HostName } : {}),
  ...(p.OS ? { os: p.OS } : {}),
  ips: p.TailscaleIPs ?? [],
  online: p.Online === true,
  active: p.Active === true,
  ...(p.CurAddr ? { curAddr: p.CurAddr } : {}),
  ...(p.Relay ? { relay: p.Relay } : {}),
  ...(p.PeerRelay ? { peerRelay: p.PeerRelay } : {}),
})

/** Parses `tailscale status --json`. Pure. */
export const parseTailscaleStatus = (text: string): TailscaleStatus => {
  const json = JSON.parse(text) as StatusJson
  const status: TailscaleStatus = {
    installed: true,
    running: json.BackendState === 'Running',
    ips: (json.Self?.TailscaleIPs ?? []).filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)),
  }
  const dns = json.Self?.DNSName?.replace(/\.$/, '')
  if (dns) status.dnsName = dns.toLowerCase()
  if (json.CurrentTailnet?.Name) status.tailnet = json.CurrentTailnet.Name
  if (json.Peer && typeof json.Peer === 'object')
    status.peers = Object.values(json.Peer).map(parsePeer)
  return status
}

interface FunnelJson {
  AllowFunnel?: Record<string, boolean> | null
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> | null }> | null
}

/** Parses `tailscale funnel status --json`: the sites open to the internet. Pure. */
export const parseFunnels = (text: string): Funnel[] => {
  const json = JSON.parse(text) as FunnelJson
  return Object.entries(json.Web ?? {}).flatMap(([host, site]) => {
    const proxy = site.Handlers?.['/']?.Proxy
    if (!proxy || !json.AllowFunnel?.[host]) return []
    return [{ url: `https://${host.toLowerCase().replace(/:443$/, '')}`, proxy }]
  })
}

/** The public address that leads to this server's `port`, if there is one. Pure. */
export const publicUrl = (status: TailscaleStatus | undefined, port: number): string | undefined =>
  status?.running
    ? status.funnels?.find((f) => new RegExp(`:${port}/?$`).test(f.proxy))?.url
    : undefined

const locate = (env: NodeJS.ProcessEnv): string | undefined => {
  const found = whichSync('tailscale', env)
  if (found) return found
  if (process.platform === 'win32') {
    const p = path.join(env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')
    if (existsSync(p)) return p
  }
  if (process.platform === 'darwin') {
    const p = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
    if (existsSync(p)) return p
  }
  return undefined
}

const CACHE_MS = 30_000
let cached: { at: number; value: Promise<TailscaleStatus> } | undefined

/** Detects Tailscale; never throws (absent / stopped → `installed: false` / `running: false`). */
export const detectTailscale = (env: NodeJS.ProcessEnv = process.env): Promise<TailscaleStatus> => {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  const value = (async (): Promise<TailscaleStatus> => {
    const bin = locate(env)
    if (!bin) return { installed: false, running: false, ips: [] }
    try {
      const { stdout } = await run(bin, ['status', '--json'], {
        captureStdout: true,
        timeoutMs: 3_000,
      })
      const status = parseTailscaleStatus(stdout.toString('utf8'))
      try {
        const funnel = await run(bin, ['funnel', 'status', '--json'], {
          captureStdout: true,
          timeoutMs: 3_000,
        })
        status.funnels = parseFunnels(funnel.stdout.toString('utf8'))
      } catch {
        // An older Tailscale without Funnel.
      }
      return status
    } catch {
      // Installed but logged out / daemon stopped: `status` exits non-zero.
      return { installed: true, running: false, ips: [] }
    }
  })()
  cached = { at: Date.now(), value }
  return value
}
