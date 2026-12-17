import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import '@/app/install.ts'
import { App } from '@/app/App.tsx'
import { recordServiceWorkerError } from '@/app/serviceWorker.ts'
import { applyTheme, watchSystemTheme } from '@/app/theme.ts'
import { offerUpdate, setUpdateChecker, UPDATE_CHECK_MS } from '@/app/updates.ts'
import './styles.css'

applyTheme()
watchSystemTheme()

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Service worker: precached shell + share target. A new deploy waits until the user agrees,
// so an edit session is never reloaded under their fingers.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  let accepted = false
  const update = registerSW({
    // Typically an untrusted certificate (see app/serviceWorker.ts); the Connection check
    // explains it.
    onRegisterError: recordServiceWorkerError,
    onNeedRefresh() {
      offerUpdate(() => {
        accepted = true
        void update(true)
      })
    },
    // The worker may have been activated by a different tab. Never interrupt
    // an edit in this tab unless the user explicitly asked it to reload.
    onNeedReload() {
      if (accepted) location.reload()
      else offerUpdate(() => location.reload())
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const check = async (): Promise<'installing' | void> => {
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
