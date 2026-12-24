import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { isIos, isStandalone } from '@/app/install.ts'
import { App } from '@/app/App.tsx'
import { recordServiceWorkerError } from '@/app/serviceWorker.ts'
import { applyTheme, watchSystemTheme } from '@/app/theme.ts'
import { offerUpdate, setUpdateChecker, UPDATE_CHECK_MS, watchFilePickers } from '@/app/updates.ts'
import { watchImports } from '@/state/imports.ts'
import './styles.css'

applyTheme()
watchSystemTheme()
if (isIos() && isStandalone()) document.documentElement.dataset.iosApp = ''
watchImports()

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Service worker: precached shell + share target. A new deploy applies when Home or Settings
// is idle, else when the user agrees, so an edit session is never reloaded under their fingers.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  let accepted = false
  watchFilePickers()
  // The new worker is in charge: activated here, by the automatic step or by another tab.
  // Never interrupt an edit in this tab unless the user explicitly asked it to reload.
  const replaced = () => {
    if (accepted) location.reload()
    else offerUpdate(() => location.reload(), { run: () => location.reload(), reloads: true })
  }
  const update = registerSW({
    // Typically an untrusted certificate (see app/serviceWorker.ts); the Connection check
    // explains it.
    onRegisterError: recordServiceWorkerError,
    onNeedRefresh() {
      // workbox reports the takeover only to pages that had a worker when they loaded, so
      // Reload did nothing in the session that installed the app. The browser always says.
      navigator.serviceWorker.addEventListener('controllerchange', replaced, { once: true })
      offerUpdate(
        () => {
          accepted = true
          void update(true)
        },
        // Activates only; `replaced` then checks again that a reload interrupts nothing.
        { run: () => void update(true), reloads: false },
      )
    },
    onNeedReload: replaced,
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const check = async (): Promise<'installing' | void> => {
        // The first worker of a device is still downloading, which update() would wait for. It
        // replaces nothing: a reload already brings the host's build.
        if (!registration.active) return
        await registration.update()
        if (registration.installing || registration.waiting) return 'installing'
      }
      setUpdateChecker(check)
      setInterval(() => void check().catch(() => undefined), UPDATE_CHECK_MS)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void check().catch(() => undefined)
      })
    },
  })
}
