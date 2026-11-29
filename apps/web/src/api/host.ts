/** Payloads of the host-administration endpoints (remote access, self-update). Types only. */

export interface BuildInfo {
  sha: string
  date: string
}

/** `GET /api/remote` */
export interface RemoteAccess {
  /** The address to install the app from (MagicDNS when Tailscale runs). */
  url: string | null
  /** `url` works away from home. */
  remote: boolean
  qrSvg: string
  urls: string[]
  tailscale: {
    installed: boolean
    running: boolean
    dnsName: string | null
    ip: string | null
  } | null
}

/** `POST /api/remote/pair` */
export interface RemotePair {
  code: string
  expiresAt: string
  url: string
  qrSvg: string
}

/** `GET /api/updates` */
export interface UpdatesInfo {
  /** The updater is installed on the host (Windows + scripts/windows/update.ps1). */
  available: boolean
  enabled: boolean
  state: {
    lastCheckAt?: string
    result?: string
    message?: string
    currentSha?: string
    availableSha?: string
    deployedAt?: string
  } | null
  build: BuildInfo | null
  webBuild: BuildInfo | null
}
