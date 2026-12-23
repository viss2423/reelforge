/**
 * Settings cards for reaching and maintaining the host:
 * - Remote access: the one address to install the app from (the Tailscale MagicDNS name works
 *   at home and away, so a single install, token and service worker serve both), with QR
 *   and copy, plus a pairing QR for adding another phone.
 * - Updates: automatic deploys of new versions, last check, "Check for updates now".
 * Semantic tokens only (bg-surface, text-muted, accent), so the design system restyles them.
 */
import { Check, Copy, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '@/api/index.ts'
import type { RemotePair } from '@/api/host.ts'
import { useCheckUpdates, useRemoteAccess, useSetUpdates, useUpdates } from '@/api/queries.ts'
import { buildLabel, holdUpdate } from '@/app/updates.ts'
import { Button } from '@/components/Button.tsx'
import { IconButton } from '@/components/IconButton.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatRelative } from '@/lib/format.ts'
import { Card, Row, SectionLabel, Switch } from './kit.tsx'

const svgSrc = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/

/** Opened from an address that only answers at home, while one that works anywhere exists. */
export const isHomeOnly = (
  remote: { url: string | null; remote: boolean },
  here: { origin: string; hostname: string } = location,
): boolean =>
  remote.remote &&
  !!remote.url &&
  !LOOPBACK.test(here.hostname) &&
  new URL(remote.url).origin !== here.origin

/** Settings → Remote access. */
export function RemoteAccess() {
  const remote = useRemoteAccess()
  const [copied, setCopied] = useState(false)
  const [pair, setPair] = useState<RemotePair | null>(null)
  const [qr, setQr] = useState(false)
  const r = remote.data
  // Someone is scanning or typing the code with another phone.
  useEffect(() => (pair ? holdUpdate() : undefined), [pair])
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy', text)
    }
  }
  const showPair = async () => {
    try {
      setPair(await api.pairRemote())
    } catch (e) {
      toast.error('Could not get a pairing code', e instanceof Error ? e.message : String(e))
    }
  }
  const openAnywhere = async () => {
    try {
      location.assign((await api.pairRemote()).url)
    } catch (e) {
      toast.error('Could not open the address', e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <>
      <SectionLabel>Remote access</SectionLabel>
      <Card>
        {remote.isError ? (
          <p className="p-4 text-small text-danger">{remote.error.message}</p>
        ) : !r ? (
          <p className="p-4 text-small text-muted">Loading…</p>
        ) : (
          <div data-testid="remote-access" className="flex flex-col [&>*+*]:hairline-t">
            <Row
              label={r.remote ? 'Use this address everywhere' : 'Address'}
              hint={
                r.remote
                  ? 'Works at home and on mobile data (Tailscale). Install the app from it once.'
                  : r.tailscale?.installed
                    ? 'Start Tailscale on this computer to use ReelForge away from home.'
                    : 'Install Tailscale on this computer and your phone to use ReelForge away from home.'
              }
            />
            {isHomeOnly(r) && (
              <div className="flex flex-col gap-3 px-4 py-4" data-testid="home-only">
                <p className="text-small text-muted">
                  This copy of the app works on your home Wi-Fi only. With Tailscale on, open the
                  address below and add it to your Home Screen. Your projects are already there.
                </p>
                <Button size="sm" className="self-start" onClick={() => void openAnywhere()}>
                  Open the address that works anywhere
                </Button>
              </div>
            )}
            {r.url && (
              <div className="flex flex-col gap-3 px-4 py-4">
                <div className="flex w-full items-center gap-2">
                  <code
                    className="min-w-0 flex-1 truncate rounded-xl bg-surface-2 px-3.5 py-3 text-small"
                    data-testid="remote-url"
                  >
                    {r.url}
                  </code>
                  <IconButton
                    variant="solid"
                    label="Copy address"
                    icon={copied ? <Check size={18} /> : <Copy size={18} />}
                    onClick={() => void copy(r.url!)}
                  />
                </div>
                {/* The QR codes are big: shown on request only. */}
                <div className="flex flex-wrap gap-2">
                  {r.qrSvg && (
                    <Button
                      size="sm"
                      aria-expanded={qr}
                      icon={<QrCode size={15} aria-hidden />}
                      onClick={() => setQr((v) => !v)}
                    >
                      {qr ? 'Hide QR code' : 'Show QR code'}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    icon={<Smartphone size={15} aria-hidden />}
                    onClick={() => void showPair()}
                  >
                    Pair another device
                  </Button>
                </div>
                {qr && r.qrSvg && (
                  <img
                    src={svgSrc(r.qrSvg)}
                    alt={`QR code for ${r.url}`}
                    className="animate-rise size-44 self-center rounded-xl bg-white p-2"
                  />
                )}
                {pair && pair.qrSvg && (
                  <div className="animate-rise flex flex-col items-center gap-1 text-center">
                    <img
                      src={svgSrc(pair.qrSvg)}
                      alt="Pairing QR code"
                      className="size-44 rounded-xl bg-white p-2"
                    />
                    <span className="mt-1 text-small">
                      Code <span className="font-semibold tabular-nums">{pair.code}</span>
                    </span>
                    <span className="text-small text-muted">
                      Scan with the new phone · expires {formatRelative(pair.expiresAt)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Card>
    </>
  )
}

const RESULT_TEXT: Record<string, string> = {
  'up-to-date': 'Up to date',
  deployed: 'Updated',
  deferred: 'Waiting until nothing is running',
  'waiting-ci': 'New version is still being tested',
  failed: 'Last update failed',
  'rolled-back': 'Last update failed and was undone',
  disabled: 'Automatic updates are off',
  checking: 'Checking…',
}

/** Settings → Updates. */
export function Updates() {
  const updates = useUpdates()
  const setUpdates = useSetUpdates()
  const check = useCheckUpdates()
  const u = updates.data
  if (!u) return null
  const enabled = u.enabled
  const state = u.state
  const server = u.build
  return (
    <>
      <SectionLabel>Updates</SectionLabel>
      <Card>
        <div data-testid="updates" className="flex flex-col [&>*+*]:hairline-t">
          <Row
            label="Update automatically"
            hint={
              u.available
                ? 'New versions install on this computer when nothing is running'
                : 'Run scripts\\windows\\install-autostart.ps1 on the computer to enable'
            }
          >
            <Switch
              label="Update automatically"
              checked={enabled}
              disabled={setUpdates.isPending}
              onChange={(on) =>
                setUpdates.mutate(on, {
                  onError: (e) => toast.error('Could not save', e.message),
                })
              }
            />
          </Row>
          <Row
            label="Version"
            hint={
              state?.lastCheckAt
                ? `${(state.result && RESULT_TEXT[state.result]) ?? state.result ?? ''} · checked ${formatRelative(state.lastCheckAt)}`
                : undefined
            }
          >
            {server
              ? buildLabel(server.sha, server.date)
              : buildLabel(__APP_BUILD__, __APP_BUILD_DATE__)}
          </Row>
          {state?.message && state.result !== 'up-to-date' && (
            <p className="px-4 py-2.5 text-small text-muted">{state.message}</p>
          )}
          <div className="px-4 py-3">
            <Button
              variant="secondary"
              size="sm"

              disabled={!u.available || check.isPending}
              onClick={() =>
                check.mutate(undefined, {
                  onSuccess: () => toast('Checking for updates…'),
                  onError: (e) => toast.error('Could not check for updates', e.message),
                })
              }
            >
              <RefreshCw size={16} aria-hidden className={cn(check.isPending && 'animate-spin')} />
              Check for updates now
            </Button>
          </div>
        </div>
      </Card>
    </>
  )
}
