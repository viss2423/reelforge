import {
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
import { buildLabel } from '@/app/updates.ts'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { auth, deviceId } from '@/api/index.ts'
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
import { deviceLabels } from '@/lib/devices.ts'
import { formatBytes, formatRelative } from '@/lib/format.ts'
import { nicheLabel, sourceLabel } from '@/lib/trends.ts'
import { AppFrame, SectionTitle } from './AppFrame.tsx'
import { RemoteAccess, Updates } from './settings/HostAccess.tsx'

/**
 * Settings, grouped into calm cards: look, this app, devices, your computer and content
 * updates. Everything technical (trend sources, publishing, diagnostics, storage,
 * versions) sits under "Advanced".
 */
export function SettingsScreen() {
  const [advanced, setAdvanced] = useState(false)
  return (
    <AppFrame title="Settings">
      <div className="mx-auto grid max-w-5xl grid-cols-1 gap-x-8 lg:grid-cols-2">
        <div className="min-w-0">
          <Appearance />
          <Install />
          <Devices />
        </div>
        <div className="min-w-0">
          <Host />
          <RemoteAccess />
          <Content />
          <Updates />
        </div>
      </div>
      <div className="mx-auto mt-8 max-w-5xl">
        <button
          type="button"
          aria-expanded={advanced}
          aria-controls="settings-advanced"
          onClick={() => setAdvanced((v) => !v)}
          className="flex h-12 w-full items-center justify-between rounded-xl border border-line bg-surface px-4 font-medium hover:bg-surface-2"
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
            className="animate-rise grid grid-cols-1 gap-x-8 lg:grid-cols-2"
          >
            <div className="min-w-0">
              <TrendsAdvanced />
              <Storage />
            </div>
            <div className="min-w-0">
              <Diagnostics />
            </div>
          </div>
        )}
        <About />
      </div>
    </AppFrame>
  )
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex flex-col divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Label (plus a muted one-liner) on the left, value or control on the right. */
function Row({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex min-h-12 items-center justify-between gap-4 px-4 py-2.5', className)}>
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        {hint && <div className="truncate text-small text-muted">{hint}</div>}
      </div>
      {children !== undefined && (
        <div className="max-w-[55%] min-w-0 shrink-0 text-right text-small break-words text-muted tabular-nums">
          {children}
        </div>
      )}
    </div>
  )
}

const DASH = '—'

function Appearance() {
  const pref = useThemePref()
  return (
    <>
      <SectionTitle>Look</SectionTitle>
      <SegmentedControl<ThemePref>
        label="Theme"
        value={pref}
        onChange={setThemePref}
        options={[
          {
            value: 'dark',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Moon size={15} aria-hidden /> Dark
              </span>
            ),
          },
          {
            value: 'light',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Sun size={15} aria-hidden /> Light
              </span>
            ),
          },
          {
            value: 'system',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Monitor size={15} aria-hidden /> Auto
              </span>
            ),
          },
        ]}
      />
    </>
  )
}

function Install() {
  const state = useInstallState()
  if (state === 'unsupported') return null
  return (
    <>
      <SectionTitle>App</SectionTitle>
      <Card>
        {state === 'installed' ? (
          <Row label="Installed" hint="ReelForge is on this device" />
        ) : state === 'available' ? (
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
                In Safari, tap <Share size={12} className="inline align-[-1px]" /> Share, then Add
                to Home Screen
              </>
            }
          />
        )}
      </Card>
    </>
  )
}

function Devices() {
  const devices = useDevices()
  const revoke = useRevokeDevice()
  const navigate = useNavigate()
  const me = deviceId()
  const labels = deviceLabels(devices.data ?? [])
  const signOut = () => {
    auth.clear()
    void navigate('/pair', { replace: true })
  }
  return (
    <>
      <SectionTitle>Devices</SectionTitle>
      <Card>
        {devices.isPending ? (
          <div className="p-4">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : devices.isError ? (
          <p className="p-4 text-small text-danger">{devices.error.message}</p>
        ) : (
          devices.data.map((d) => {
            const current = d.current ?? d.id === me
            const name = labels.get(d.id) ?? d.name
            return (
              <div key={d.id} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                <Smartphone
                  size={20}
                  strokeWidth={1.75}
                  className="shrink-0 text-muted"
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate" data-testid="device-name">
                    {name}
                  </p>
                  <p className="truncate text-small text-muted">
                    {[
                      current && 'This device',
                      d.lastSeenAt && `Active ${formatRelative(d.lastSeenAt)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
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
      </Card>
      <Card className="mt-3">
        <button
          type="button"
          onClick={signOut}
          className="flex min-h-12 items-center gap-3 px-4 text-left text-danger hover:bg-surface-2"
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
      <SectionTitle>Your computer</SectionTitle>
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
            <Row label="Name" hint="Where your videos are edited and saved">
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
      <SectionTitle>Content</SectionTitle>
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
      <SectionTitle>Trends</SectionTitle>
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
                  <li key={s.id} className="flex items-center justify-between gap-3 text-small">
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          'size-2 rounded-full',
                          s.state === 'ok'
                            ? 'bg-success'
                            : s.state === 'error'
                              ? 'bg-danger'
                              : 'bg-line-strong',
                        )}
                      />
                      {sourceLabel(s.id)}
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="min-w-0 truncate text-right text-xs text-muted"
                        title={s.error}
                      >
                        {s.state === 'ok'
                          ? `${s.items} items`
                          : s.state === 'disabled'
                            ? (s.error ?? 'Off')
                            : 'Unavailable'}
                      </span>
                      <SourceSwitch source={s} settings={t.settings} />
                    </span>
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
              <button
                type="button"
                role="switch"
                aria-checked={autoPublish}
                aria-label="Auto-publish trends"
                disabled={!t.publishAvailable || settings.isPending}
                onClick={() =>
                  settings.mutate(
                    { autoPublish: !autoPublish },
                    { onError: (e) => toast.error('Could not save', e.message) },
                  )
                }
                className={cn(
                  'relative block h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-40',
                  autoPublish ? 'bg-accent' : 'bg-surface-3',
                )}
              >
                <span
                  className={cn(
                    'absolute top-0.5 size-6 rounded-full bg-white transition-[left] duration-200 ease-[var(--ease-spring)]',
                    autoPublish ? 'left-[22px]' : 'left-0.5',
                  )}
                />
              </button>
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
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`Use ${sourceLabel(source.id)}`}
      disabled={save.isPending}
      onClick={toggle}
      className={cn(
        'relative block h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40',
        on ? 'bg-accent' : 'bg-surface-3',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 size-4 rounded-full bg-white transition-[left] duration-200',
          on ? 'left-[18px]' : 'left-0.5',
        )}
      />
    </button>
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
      <p className="text-[15px] font-medium">My niches</p>
      <p className="mb-2 text-xs text-muted">Topics in these come first on Trending.</p>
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
                  'h-8 rounded-full px-3 text-[13px] font-medium transition-colors',
                  on ? 'bg-accent text-accent-fg' : 'bg-surface-2 text-muted hover:text-fg',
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
      <SectionTitle>Diagnostics</SectionTitle>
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
              <span key={u} className="block tabular-nums text-xs break-all">
                {u}
              </span>
            ))}
          </Row>
        ) : null}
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
      <SectionTitle>This device</SectionTitle>
      <Card>
        <Row label="App cache" hint="Media and exports stay on your computer">
          {estimate?.usage !== undefined ? formatBytes(estimate.usage) : DASH}
        </Row>
      </Card>
    </>
  )
}

function About() {
  const health = useHealth()
  const server = health.data?.build
  return (
    <p className="mt-8 text-center text-xs text-muted" data-testid="about-version">
      ReelForge {__APP_VERSION__} · {buildLabel(__APP_BUILD__, __APP_BUILD_DATE__)}
      {health.data?.version && health.data.version !== __APP_VERSION__
        ? ` · server ${health.data.version}`
        : ''}
      {server && server.sha !== __APP_BUILD__
        ? ` · server ${buildLabel(server.sha, server.date)}`
        : ''}
      <br />
      Open source and self-hosted: your videos never leave your computer.
    </p>
  )
}
