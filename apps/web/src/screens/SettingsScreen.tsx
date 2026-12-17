import {
  Activity,
  ChevronDown,
  Download,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Share,
  Smartphone,
  Sun,
} from 'lucide-react'
import { buildLabel, checkDeviceUpdate, isNewerBuild, useUpdateAction } from '@/app/updates.ts'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { auth, deviceId, type SystemInfo } from '@/api/index.ts'
import {
  useDevices,
  useHealth,
  usePacks,
  useRefreshTrends,
  useRevokeDevice,
  useSyncPacks,
  useSystem,
  useTrendSettings,
  useTrends,
} from '@/api/queries.ts'
import { promptInstall, useInstallState } from '@/app/install.ts'
import { setThemePref, useThemePref, type ThemePref } from '@/app/theme.ts'
import { Button } from '@/components/Button.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { Skeleton } from '@/components/Skeleton.tsx'
import { toast } from '@/components/Toast.tsx'
import { cn } from '@/lib/cn.ts'
import { connectionLabel, deviceLabels, notBackSincePairing } from '@/lib/devices.ts'
import { formatBytes, formatRelative } from '@/lib/format.ts'
import { nicheLabel, platformLabel, sourceLabel, sourceStatusText } from '@/lib/trends.ts'
import { AppFrame } from './AppFrame.tsx'
import { AssistLog } from './settings/AssistLog.tsx'
import { RemoteAccess, Updates } from './settings/HostAccess.tsx'
import { Card, Row, SectionLabel, Switch } from './settings/kit.tsx'

/**
 * Settings, grouped into calm cards: look, this app, devices, your computer and content
 * updates. Everything technical (trend sources, publishing, diagnostics, storage,
 * versions) sits under "Advanced".
 */
export function SettingsScreen() {
  const [advanced, setAdvanced] = useState(false)
  return (
    <AppFrame title="Settings">
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-2">
        <div className="min-w-0">
          <Appearance />
          <DeviceUpdate />
          <Devices />
        </div>
        <div className="min-w-0">
          <Host />
          <RemoteAccess />
          <Updates />
          <Content />
        </div>
      </div>
      <div className="mt-8">
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls="settings-advanced"
          onClick={() => setAdvanced((v) => !v)}
          className="pressable flex h-14 w-full items-center justify-between rounded-lg border border-line bg-surface px-4 font-semibold hover:bg-surface-2"
        >
          Advanced
          <ChevronDown
            size={18}
            aria-hidden
            className={cn('text-muted transition-transform duration-200', advanced && 'rotate-180')}
          />
        </button>
        {advanced && (
          <div
            id="settings-advanced"
            className="animate-rise mt-4 grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-2"
          >
            <div className="min-w-0">
              <TrendsAdvanced />
              <Storage />
            </div>
            <div className="min-w-0">
              <Diagnostics />
              <AssistLog />
            </div>
          </div>
        )}
        <About />
      </div>
    </AppFrame>
  )
}

const DASH = '—'
/** Devices listed before "Show all". */
const DEVICES_SHOWN = 3

function Appearance() {
  const pref = useThemePref()
  return (
    <>
      <SectionLabel>Appearance</SectionLabel>
      <Card className="p-1.5">
        <SegmentedControl<ThemePref>
          label="Theme"
          value={pref}
          onChange={setThemePref}
          options={[
            {
              value: 'dark',
              label: (
                <span className="inline-flex items-center gap-1.5 max-[360px]:[&>svg]:hidden">
                  <Moon size={15} aria-hidden /> Dark
                </span>
              ),
            },
            {
              value: 'light',
              label: (
                <span className="inline-flex items-center gap-1.5 max-[360px]:[&>svg]:hidden">
                  <Sun size={15} aria-hidden /> Light
                </span>
              ),
            },
            {
              value: 'system',
              label: (
                <span className="inline-flex items-center gap-1.5 max-[360px]:[&>svg]:hidden">
                  <Monitor size={15} aria-hidden /> Auto
                </span>
              ),
            },
          ]}
        />
      </Card>
    </>
  )
}

/** Install prompt; nothing once the app is installed (About then says so). */
function Install() {
  const state = useInstallState()
  if (state === 'unsupported' || state === 'installed') return null
  return state === 'available' ? (
    <Row label="Install the app" hint="Full screen, works like a native app">
      <Button
        size="sm"
        variant="primary"
        icon={<Download size={16} />}
        onClick={() => void promptInstall()}
      >
        Install
      </Button>
    </Row>
  ) : (
    <Row
      label="Add to Home Screen"
      hint={
        <>
          In Safari, tap <Share size={12} className="inline align-[-1px]" /> Share, then Add to Home
          Screen
        </>
      }
    />
  )
}

function Devices() {
  const devices = useDevices()
  const revoke = useRevokeDevice()
  const navigate = useNavigate()
  const me = deviceId()
  const labels = deviceLabels(devices.data ?? [])
  const webBuild = useHealth().data?.web?.sha
  const signOut = () => {
    auth.clear()
    void navigate('/pair', { replace: true })
  }
  const [all, setAll] = useState(false)
  const isMine = (d: { id: string; current?: boolean | undefined }) => d.current ?? d.id === me
  // This device first, then the rest as the host lists them; long lists fold after a few.
  const list = (devices.data ?? []).toSorted((a, b) => Number(isMine(b)) - Number(isMine(a)))
  const shown = all ? list : list.slice(0, DEVICES_SHOWN)
  return (
    <>
      <SectionLabel>Devices</SectionLabel>
      <Card className="empty:hidden">
        {devices.isPending ? (
          <div className="p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : devices.isError ? (
          <p className="p-4 text-small text-danger">{devices.error.message}</p>
        ) : (
          shown.map((d) => {
            const current = isMine(d)
            const name = labels.get(d.id) ?? d.name
            return (
              <div key={d.id} className="flex min-h-14 items-center gap-3 px-4 py-3">
                <span
                  aria-hidden
                  className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-2 text-muted"
                >
                  <Smartphone size={18} strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate" data-testid="device-name">
                    {name}
                  </p>
                  <p className="text-small break-words text-muted" data-testid="device-status">
                    {[
                      current && 'This device',
                      d.online
                        ? 'Online now'
                        : d.lastSeenAt && `Active ${formatRelative(d.lastSeenAt)}`,
                      connectionLabel(d.connection),
                      d.clientBuild &&
                        webBuild &&
                        d.clientBuild !== webBuild &&
                        `older app (${d.clientBuild.slice(0, 7)})`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {!current && notBackSincePairing(d) && (
                    <p className="text-small text-warning" data-testid="device-not-back">
                      Not seen since pairing{d.createdAt ? ` ${formatRelative(d.createdAt)}` : ''}.
                      On that device, install the certificate from the pairing page and open the app
                      from the address in Remote access, then run Settings → Connection check there.
                    </p>
                  )}
                </div>
                {!current && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-danger"
                    loading={revoke.isPending && revoke.variables === d.id}
                    onClick={() =>
                      revoke.mutate(d.id, {
                        onSuccess: () => toast.success(`${name} removed`),
                        onError: (e) => toast.error('Could not remove device', e.message),
                      })
                    }
                  >
                    Remove
                  </Button>
                )}
              </div>
            )
          })
        )}
        {list.length > DEVICES_SHOWN && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
            className="flex min-h-12 items-center gap-2 px-4 text-left text-small font-medium text-accent hover:bg-surface-2"
          >
            {all ? 'Show fewer' : `Show all ${list.length} devices`}
            <ChevronDown
              size={16}
              aria-hidden
              className={cn('transition-transform duration-200', all && 'rotate-180')}
            />
          </button>
        )}
      </Card>
      <Card className="mt-3">
        <Row label="Connection check" hint="Test the connection to your computer">
          <Button
            variant="secondary"
            icon={<Activity size={15} />}
            onClick={() => void navigate('/connection')}
          >
            Run
          </Button>
        </Row>
        <button
          type="button"
          onClick={signOut}
          className="flex min-h-14 items-center gap-3 px-4 text-left text-danger hover:bg-surface-2"
        >
          <LogOut size={18} strokeWidth={1.75} aria-hidden />
          Forget this device
        </button>
      </Card>
    </>
  )
}

const useEncoders = () => {
  const s = useSystem().data
  return s?.hwEncoders
    ? Object.entries(s.hwEncoders)
        .filter(([, v]) => typeof v === 'string' && v)
        .map(([, v]) => v as string)
    : []
}

function Host() {
  const sys = useSystem()
  const s = sys.data
  const encoders = useEncoders()
  return (
    <>
      <SectionLabel>Your computer</SectionLabel>
      <Card>
        {sys.isPending ? (
          <div className="flex flex-col gap-2 p-4">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-6 w-full" />
            ))}
          </div>
        ) : sys.isError ? (
          <p className="p-4 text-small text-danger">{sys.error.message}</p>
        ) : (
          <>
            <Row label="Name" hint="Edits and stores your videos">
              {s?.hostname ?? DASH}
            </Row>
            <Row label="Free space">{s?.disk ? formatBytes(s.disk.free) : DASH}</Row>
            <Row label="Export speed" hint={encoders.length ? encoders.join(', ') : undefined}>
              {encoders.length ? 'Fast (GPU)' : 'Standard (CPU)'}
            </Row>
          </>
        )}
      </Card>
    </>
  )
}

function Content() {
  const packs = usePacks()
  const sync = useSyncPacks()
  const trends = useTrends()
  const refresh = useRefreshTrends()
  const idx = packs.data?.index
  const t = trends.data
  return (
    <>
      <SectionLabel>Content</SectionLabel>
      <Card>
        <Row
          label="Templates & effects"
          hint={idx ? `Updated ${formatRelative(idx.updatedAt)}` : undefined}
        >
          <Button
            size="sm"
            variant="ghost"

            icon={<RefreshCw size={15} />}
            loading={sync.isPending}
            onClick={() =>
              sync.mutate(undefined, {
                onSuccess: () => toast.success('Checking for new templates…'),
                onError: (e) => toast.error('Update check failed', e.message),
              })
            }
          >
            Check
          </Button>
        </Row>
        {t && (
          <Row
            label="Trends"
            hint={
              t.running
                ? 'Checking now…'
                : t.generatedAt
                  ? `Updated ${formatRelative(t.generatedAt)}`
                  : 'Not checked yet'
            }
          >
            <Button
              size="sm"
              variant="ghost"

              icon={<RefreshCw size={15} />}
              loading={refresh.isPending || t.running}
              onClick={() =>
                refresh.mutate(undefined, {
                  onSuccess: () => toast.success('Refreshing trends…'),
                  onError: (e) => toast.error('Could not refresh trends', e.message),
                })
              }
            >
              Refresh now
            </Button>
          </Row>
        )}
      </Card>
    </>
  )
}

/** Trend engine internals: per-source status, local AI use, auto-publish to GitHub. */
function TrendsAdvanced() {
  const trends = useTrends()
  const settings = useTrendSettings()
  const t = trends.data
  const autoPublish = t?.settings.autoPublish ?? false
  return (
    <>
      <SectionLabel>Trends</SectionLabel>
      <Card>
        {trends.isPending ? (
          <div className="p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : trends.isError ? (
          <p className="p-4 text-small text-danger">{trends.error.message}</p>
        ) : t ? (
          <>
            {t.nextRunAt && !t.running && (
              <Row label="Next check">{formatRelative(t.nextRunAt)}</Row>
            )}
            {t.lastError && <Row label="Last error">{t.lastError}</Row>}
            <Row label="Local AI">{t.llm.used ? 'Writing new presets' : 'Ranking only'}</Row>
            <div className="px-4 py-3" data-testid="trend-sources">
              <p className="mb-2">Sources</p>
              <ul className="flex flex-col gap-1.5">
                {t.sources.map((s) => (
                  <li
                    key={s.id}
                    data-testid={`trend-source-${s.id}`}
                    data-state={s.state}
                    className="flex items-start justify-between gap-3 text-small"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            s.state === 'ok'
                              ? 'bg-success'
                              : s.state === 'error'
                                ? 'bg-danger'
                                : 'bg-line-strong',
                          )}
                        />
                        {sourceLabel(s.id)}
                        {s.platform && (
                          <span className="text-label text-muted">{platformLabel(s.platform)}</span>
                        )}
                      </span>
                      <span
                        className="pl-4 text-small text-muted"
                        data-testid="trend-source-status"
                      >
                        {sourceStatusText(s)}
                      </span>
                      {s.terms && (s.optIn || s.state !== 'ok') && (
                        <span className="pl-4 text-small text-muted">{s.terms}</span>
                      )}
                    </span>
                    <SourceSwitch source={s} settings={t.settings} />
                  </li>
                ))}
              </ul>
            </div>
            <NichePicker settings={t.settings} niches={t.niches ?? []} />
            <Row
              label="Auto-publish to GitHub"
              hint={
                !t.publishAvailable
                  ? 'Set PUBLISH_TRENDS=github on the computer'
                  : t.publish
                    ? `${t.publish.status} ${formatRelative(t.publish.at)}`
                    : undefined
              }
            >
              <Switch
                label="Auto-publish trends"
                checked={autoPublish}
                disabled={!t.publishAvailable || settings.isPending}
                onChange={(on) =>
                  settings.mutate(
                    { autoPublish: on },
                    { onError: (e) => toast.error('Could not save', e.message) },
                  )
                }
              />
            </Row>
          </>
        ) : null}
      </Card>
    </>
  )
}

type TrendsData = NonNullable<ReturnType<typeof useTrends>['data']>

/** Per-source on/off (opt-in sources such as Instagram start off). */
function SourceSwitch({
  source,
  settings,
}: {
  source: TrendsData['sources'][number]
  settings: TrendsData['settings']
}) {
  const save = useTrendSettings()
  const on = source.optIn
    ? (settings.enabledOptIn ?? []).includes(source.id)
    : !(settings.disabledSources ?? []).includes(source.id)
  const toggle = () => {
    const list = source.optIn ? (settings.enabledOptIn ?? []) : (settings.disabledSources ?? [])
    const has = list.includes(source.id)
    const next = has ? list.filter((x) => x !== source.id) : [...list, source.id]
    save.mutate(source.optIn ? { enabledOptIn: next } : { disabledSources: next }, {
      onError: (e) => toast.error('Could not save', e.message),
    })
  }
  return (
    <Switch
      label={`Use ${sourceLabel(source.id)}`}
      checked={on}
      disabled={save.isPending}
      onChange={toggle}
    />
  )
}

/** The owner's niches: their topics come first on Trending ("For you"). */
function NichePicker({
  settings,
  niches,
}: {
  settings: TrendsData['settings']
  niches: readonly string[]
}) {
  const save = useTrendSettings()
  if (!niches.length) return null
  const mine = settings.niches ?? []
  return (
    <div className="px-4 py-3" data-testid="trend-niches">
      <p>My niches</p>
      <p className="mb-2 text-small text-muted">Topics in these come first on Trending.</p>
      <ul className="flex flex-wrap gap-1.5">
        {niches.map((n) => {
          const on = mine.includes(n)
          return (
            <li key={n}>
              <button
                type="button"
                aria-pressed={on}
                disabled={save.isPending}
                onClick={() =>
                  save.mutate(
                    { niches: on ? mine.filter((x) => x !== n) : [...mine, n] },
                    { onError: (e) => toast.error('Could not save', e.message) },
                  )
                }
                className={cn(
                  'pressable min-h-11 rounded-md px-3 text-small font-medium',
                  on ? 'bg-fg text-canvas' : 'bg-surface-2 text-muted hover:text-fg',
                )}
              >
                {nicheLabel(n)}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Diagnostics() {
  const sys = useSystem()
  const packs = usePacks()
  const s = sys.data
  const encoders = useEncoders()
  const idx = packs.data?.index
  return (
    <>
      <SectionLabel>Diagnostics</SectionLabel>
      <Card>
        <Row label="CPU">{s?.cpu ? `${s.cpu.model} · ${s.cpu.threads} threads` : DASH}</Row>
        <Row label="GPU">{s?.gpu ?? DASH}</Row>
        <Row label="GPU encoders">{encoders.length ? encoders.join(', ') : 'None'}</Row>
        {s?.memory && <Row label="Memory">{formatBytes(s.memory.total)}</Row>}
        <Row label="Disk">
          {s?.disk ? `${formatBytes(s.disk.free)} free of ${formatBytes(s.disk.total)}` : DASH}
        </Row>
        <Row label="FFmpeg">{s?.ffmpegVersion ?? DASH}</Row>
        <Row label="Speech models">
          {[
            s?.parakeet && 'Parakeet v3 (CPU)',
            s?.whisper?.installed && (s.whisper.models.join(', ') || null),
          ]
            .filter(Boolean)
            .join(' · ') || 'Not installed'}
        </Row>
        <Row label="AI model">
          {s?.llm?.installed
            ? `${(s.llm.model ?? 'Installed').replace(/\.gguf$/i, '')}${s.llm.speculative ? ' · fast decoding' : ''}`
            : 'Not installed (run pnpm bootstrap)'}
        </Row>
        {s?.parakeet && (
          <Row label="Credits">Speech recognition: NVIDIA Parakeet-TDT-0.6B-v3 (CC BY 4.0)</Row>
        )}
        <Row label="Content packs">
          {idx ? `v${idx.version} · ${idx.packs.length} packs` : DASH}
        </Row>
        {s?.tailscale?.hostname && <Row label="Tailscale">{s.tailscale.hostname}</Row>}
        {s?.urls?.length ? (
          <Row label="Addresses">
            {s.urls.map((u) => (
              <span key={u} className="block break-all tabular-nums">
                {u}
              </span>
            ))}
          </Row>
        ) : null}
      </Card>
      {s?.host?.choices.length ? <HostProfile host={s.host} /> : null}
    </>
  )
}

/** What runs where on the host computer, and why (chosen from its RAM and GPUs). */
function HostProfile({ host }: { host: NonNullable<SystemInfo['host']> }) {
  return (
    <>
      <SectionLabel>Host profile</SectionLabel>
      <Card>
        {host.choices.map((c) => (
          <Row
            key={c.area}
            label={c.area}
            hint={<span className={cn(c.warn && 'text-warning')}>{c.why}</span>}
          >
            {c.choice}
          </Row>
        ))}
      </Card>
    </>
  )
}

function Storage() {
  const [estimate, setEstimate] = useState<StorageEstimate | null>(null)
  useEffect(() => {
    // Absent on insecure origins (plain-HTTP LAN access).
    if (typeof navigator.storage?.estimate !== 'function') return
    let alive = true
    void navigator.storage
      .estimate()
      .then((e) => {
        if (alive) setEstimate(e)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  return (
    <>
      <SectionLabel>This device</SectionLabel>
      <Card>
        <Row label="App cache" hint="Media and exports stay on your computer">
          {estimate?.usage !== undefined ? formatBytes(estimate.usage) : DASH}
        </Row>
      </Card>
    </>
  )
}

const deviceMessages = {
  idle: '',
  checking: 'Checking your computer\u2026',
  current: 'Up to date with your computer.',
  unknown: 'Version unavailable. Check your connection and try again.',
  installing: 'Downloading the update. You can keep editing.',
  reload: 'Update ready. Save your work before reloading.',
}

/** The local app can lag behind the host, even when host auto-updates are on. */
function DeviceUpdate() {
  const health = useHealth()
  const server = health.data?.build
  const apply = useUpdateAction()
  const [result, setResult] = useState<keyof typeof deviceMessages>('idle')
  const reload = apply ?? (result === 'reload' ? () => location.reload() : undefined)
  const different = isNewerBuild(health.data?.web?.sha)
  const message = reload
    ? deviceMessages.reload
    : different && (result === 'idle' || result === 'current')
      ? 'Your computer has a different version.'
      : deviceMessages[result]

  const check = async () => {
    if (!navigator.onLine) return setResult('unknown')
    setResult('checking')
    try {
      const fresh = await health.refetch({ throwOnError: true })
      setResult(await checkDeviceUpdate(fresh.data?.web?.sha))
    } catch {
      setResult('unknown')
    }
  }

  return (
    <>
      <SectionLabel>App on this device</SectionLabel>
      <Card>
        <div className="p-4" data-testid="device-update">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div data-testid="about-version">
              <div className="font-medium">ReelForge {__APP_VERSION__}</div>
              <div className="text-small text-muted">
                {buildLabel(__APP_BUILD__, __APP_BUILD_DATE__)}
              </div>
              {server && server.sha !== __APP_BUILD__ && (
                <div className="text-small text-muted">
                  Computer {health.data?.version} {buildLabel(server.sha, server.date)}
                </div>
              )}
            </div>
            <Button
              variant={reload ? 'primary' : 'secondary'}
              loading={!reload && result === 'checking'}
              onClick={reload ?? (() => void check())}
            >
              {reload ? 'Reload app' : 'Check app version'}
            </Button>
          </div>
          <div role="status" className="text-small text-muted empty:hidden mt-2">
            {message}
          </div>
        </div>
        <Install />
      </Card>
    </>
  )
}

function About() {
  const installed = useInstallState() === 'installed'
  return (
    <p className="mt-8 border-t border-line pt-6 text-small leading-relaxed text-muted [overflow-wrap:anywhere]">
      {installed && 'Installed on this device · '}Open source. Your computer stores your media and
      exports.
    </p>
  )
}
