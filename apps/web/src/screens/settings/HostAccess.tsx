/**
 * Settings cards for reaching and maintaining the host:
 * - Remote access: the one address to install the app from (the Tailscale MagicDNS name works
 *   at home and away, so a single install, token and service worker serve both), with QR
 *   and copy, plus a pairing QR for adding another phone.
 * - Updates: automatic deploys of new versions, last check, "Check for updates now".
 * Semantic tokens only (bg-surface, text-muted, accent), so the design system restyles them.
 */
import { Check, Copy, QrCode, RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api } from '@/api/index.ts'
import type { RemotePair } from '@/api/host.ts'
import { useCheckUpdates, useRemoteAccess, useSetUpdates, useUpdates } from '@/api/queries.ts'
import { buildLabel } from '@/app/updates.ts'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { formatRelative } from '@/lib/format.ts'
import { SectionTitle } from '../AppFrame.tsx'

const svgSrc = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

function Card({ children }: { children: ReactNode }) {
  return <div className="flex flex-col overflow-hidden rounded-2xl bg-surface">{children}</div>
}

function Line({
  label,
  hint,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <div className="text-[15px] font-medium">{label}</div>
        {hint && <div className="text-xs text-muted">{hint}</div>}
      </div>
      {children !== undefined && (
        <div className="min-w-0 shrink text-right text-sm break-words text-muted">{children}</div>
      )}
    </div>
  )
}

/** Settings → Remote access. */
export function RemoteAccess() {
  const remote = useRemoteAccess()
  const [copied, setCopied] = useState(false)
  const [pair, setPair] = useState<RemotePair | null>(null)
  const r = remote.data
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
  return (
    <>
      <SectionTitle>Remote access</SectionTitle>
      <Card>
        {remote.isError ? (
          <p className="p-4 text-sm text-danger">{remote.error.message}</p>
        ) : !r ? (
          <p className="p-4 text-sm text-muted">Loading…</p>
        ) : (
          <div data-testid="remote-access">
            <Line
              label={r.remote ? 'Use this address everywhere' : 'Address'}
              hint={
                r.remote
                  ? 'Works at home and on mobile data (Tailscale). Install the app from it once.'
                  : r.tailscale?.installed
                    ? 'Start Tailscale on this computer to use ReelForge away from home.'
                    : 'Install Tailscale on this computer and your phone to use ReelForge away from home.'
              }
            />
            {r.url && (
              <div className="flex flex-col items-center gap-3 px-4 pb-4">
                {r.qrSvg && (
                  <img
                    src={svgSrc(r.qrSvg)}
                    alt={`QR code for ${r.url}`}
                    className="size-40 rounded-xl bg-white p-2"
                  />
                )}
                <div className="flex w-full items-center gap-2">
                  <code
                    className="min-w-0 flex-1 truncate rounded-lg bg-surface-2 px-3 py-2 text-xs"
                    data-testid="remote-url"
                  >
                    {r.url}
                  </code>
                  <Button
                    variant="secondary"

                    aria-label="Copy address"
                    onClick={() => void copy(r.url!)}
                  >
                    {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                  </Button>
                </div>
                <Button variant="secondary" onClick={() => void showPair()}>
                  <QrCode size={16} aria-hidden /> Pair another device
                </Button>
                {pair && pair.qrSvg && (
                  <div className="flex flex-col items-center gap-1 text-center">
                    <img
                      src={svgSrc(pair.qrSvg)}
                      alt="Pairing QR code"
                      className="size-40 rounded-xl bg-white p-2"
                    />
                    <span className="text-sm">
                      Code <span className="font-mono font-semibold">{pair.code}</span>
                    </span>
                    <span className="text-xs text-muted">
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
      <SectionTitle>Updates</SectionTitle>
      <Card>
        <div data-testid="updates">
          <Line
            label="Update automatically"
            hint={
              u.available
                ? 'New versions install on this computer when nothing is running'
                : 'Run scripts\\windows\\install-autostart.ps1 on the computer to enable'
            }
          >
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Update automatically"
              disabled={setUpdates.isPending}
              onClick={() =>
                setUpdates.mutate(!enabled, {
                  onError: (e) => toast.error('Could not save', e.message),
                })
              }
              className={cn(
                'relative block h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-40',
                enabled ? 'bg-accent' : 'bg-surface-3',
              )}
            >
              <span
                className={cn(
                  'absolute top-0.5 size-6 rounded-full bg-white transition-[left] duration-200 ease-[var(--ease-spring)]',
                  enabled ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </Line>
          <Line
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
          </Line>
          {state?.message && state.result !== 'up-to-date' && (
            <p className="px-4 pb-3 text-xs text-muted">{state.message}</p>
          )}
          <div className="px-4 pb-4">
            <Button
              variant="secondary"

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
