import { ChevronDown, Monitor, ShieldAlert } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ApiError } from '@/api/client.ts'
import { useHealth } from '@/api/queries.ts'
import { isCertificateError, useServiceWorkerError } from '@/app/serviceWorker.ts'
import { pairWithCode, tryLocalPair, useToken } from '@/app/session.ts'
import { certificateFix, pairPageUrl, platformOf } from '@/lib/connectionCheck.ts'
import { Button } from '@/components/Button.tsx'
import { cn } from '@/lib/cn.ts'
import { Logo } from './Logo.tsx'

export const CODE_LENGTH = 6

/** Maps a pairing failure to a message the user can act on. */
export const pairErrorMessage = (err: unknown): string => {
  if (err instanceof ApiError) {
    if (err.status === 0)
      return "Can't reach your computer. Make sure ReelForge is running and you're on the same network (or Tailscale)."
    if (err.status === 400 || err.status === 401 || err.status === 403)
      return 'That code is wrong or has expired. Check the code on your computer and try again.'
    if (err.status === 429) return 'Too many attempts. Wait a minute, then try again.'
    return err.message
  }
  return err instanceof Error ? err.message : 'Pairing failed'
}

/** Only allow same-app relative redirects after pairing (no open redirects). */
export const safeNext = (next: string | null): string =>
  next && next.startsWith('/') && !next.startsWith('//') ? next : '/'

/**
 * Pair this device with the host: type the 6-digit code shown on the host, or open the QR
 * link (`/pair?code=123456`) which pairs automatically.
 */
export function PairScreen() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const token = useToken()
  const destination = safeNext(params.get('next'))
  const [code, setCode] = useState(() =>
    (params.get('code') ?? '').replace(/\D/g, '').slice(0, CODE_LENGTH),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const autoTried = useRef(false)
  const swError = useServiceWorkerError()
  const health = useHealth()

  const submit = async (value: string) => {
    if (value.length !== CODE_LENGTH || busy) return
    setBusy(true)
    setError(null)
    try {
      await pairWithCode(value)
      void navigate(destination, { replace: true })
    } catch (err) {
      setError(pairErrorMessage(err))
      setBusy(false)
    }
  }

  // QR links carry the code: pair without a tap. On the host itself, loopback pairing
  // needs no code at all. Runs once (guarded by the ref); later input goes through the form.
  const autoPair = useEffectEvent(async () => {
    if (code.length === CODE_LENGTH) return submit(code)
    if (await tryLocalPair()) void navigate(destination, { replace: true })
  })
  useEffect(() => {
    if (autoTried.current || token) return
    autoTried.current = true
    void autoPair()
  }, [token])

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    void submit(code)
  }

  const insecure = typeof window !== 'undefined' && !window.isSecureContext
  // Chrome lets a user click past "Your connection is not private" for the page, but then
  // refuses the service worker: the sure sign that the certificate step was skipped.
  const untrusted = !insecure && isCertificateError(swError)
  const certSteps = certificateFix(
    platformOf(navigator.userAgent),
    pairPageUrl(location.hostname, health.data?.httpPort),
  )

  return (
    <div className="relative flex h-full flex-col items-center overflow-x-hidden overflow-y-auto px-5 pt-safe pb-safe">
      <div className="relative flex w-full max-w-sm flex-1 flex-col justify-center gap-8 py-12">
        <div className="flex flex-col items-center gap-4 text-center">
          <Logo className="size-14" />
          <div className="flex flex-col gap-1">
            <h1 className="text-display">Connect to your ReelForge</h1>
            <p className="text-muted">Enter the 6-digit code shown on your computer</p>
          </div>
        </div>

        {token ? (
          <div className="flex flex-col gap-4 rounded-card bg-surface p-5 text-center shadow-card">
            <p>This device is already paired.</p>
            <Button
              variant="primary"
              size="lg"
              onClick={() => void navigate(destination, { replace: true })}
            >
              Continue
            </Button>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <label htmlFor="pair-code" className="sr-only">
              Pairing code
            </label>
            <div className="relative">
              <input
                id="pair-code"
                name="code"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={CODE_LENGTH}
                placeholder="••••••"
                value={code}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? 'pair-error' : 'pair-help'}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH)
                  setCode(v)
                  setError(null)
                  if (v.length === CODE_LENGTH) void submit(v)
                }}
                className={cn(
                  'h-16 w-full rounded-2xl border-2 border-transparent bg-surface pl-[0.5em] text-center text-display tracking-[0.5em] tabular-nums shadow-card outline-none transition-colors duration-150 placeholder:text-subtle focus:border-accent',
                  error && 'border-danger',
                )}
              />
              {/* Progress dots: one per digit typed. */}
              <div aria-hidden className="mt-3 flex justify-center gap-2">
                {Array.from({ length: CODE_LENGTH }, (_, i) => (
                  <span
                    key={i}
                    className={cn(
                      'h-1 w-6 rounded-full transition-colors duration-150',
                      i < code.length ? 'bg-accent' : 'bg-surface-3',
                    )}
                  />
                ))}
              </div>
            </div>
            {error && (
              <p id="pair-error" role="alert" className="text-center text-small text-danger">
                {error}
              </p>
            )}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              block
              loading={busy}
              disabled={code.length !== CODE_LENGTH}
            >
              Pair this device
            </Button>
          </form>
        )}

        <ol
          id="pair-help"
          className="flex flex-col gap-3 rounded-card bg-surface p-4 text-small text-muted shadow-card"
        >
          {[
            <>Open ReelForge on your computer</>,
            <>
              Choose <b className="font-medium text-fg">Pair a device</b>
            </>,
            <>Type the code here, or scan its QR code with this phone</>,
          ].map((step, i) => (
            <li key={i} className="flex items-center gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-fg tabular-nums">
                {i + 1}
              </span>
              <span className="flex items-center gap-1.5">
                {i === 0 && <Monitor size={14} aria-hidden className="shrink-0" />}
                {step}
              </span>
            </li>
          ))}
        </ol>

        {untrusted && (
          <div
            role="status"
            data-testid="pair-cert-warning"
            className="flex flex-col gap-2 rounded-card bg-surface p-4 text-small shadow-card ring-2 ring-danger"
          >
            <p className="flex items-center gap-2 font-medium text-fg">
              <ShieldAlert size={18} className="shrink-0 text-danger" aria-hidden />
              This device doesn't trust ReelForge yet
            </p>
            <p className="text-muted">
              The page opened, but without the certificate uploads, live updates and installing the
              app will fail. Install it first:
            </p>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-muted">
              {certSteps.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {certSteps.link && (
              <a
                href={certSteps.link.href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center font-medium text-accent-text underline"
              >
                {certSteps.link.label}
              </a>
            )}
          </div>
        )}

        <p className="text-center text-small text-muted">
          Trouble connecting?{' '}
          <Link to="/connection" className="font-medium text-accent-text underline">
            Run a connection check
          </Link>
        </p>

        {insecure && (
          <details className="group rounded-card bg-surface text-small shadow-card">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 font-medium">
              <ShieldAlert size={18} className="shrink-0 text-warning" aria-hidden />
              <span className="flex-1">Secure connection needed to install</span>
              <ChevronDown
                size={16}
                aria-hidden
                className="shrink-0 text-muted transition-transform group-open:rotate-180"
              />
            </summary>
            <p className="px-4 pb-4 text-muted">
              Open the pairing page on your computer's <b className="text-fg">http://…:8080</b>{' '}
              address, install the ReelForge certificate once, then use the{' '}
              <b className="text-fg">https://…:8443</b> link. Until then the app works but can't be
              installed or used offline.
            </p>
          </details>
        )}
      </div>
    </div>
  )
}
