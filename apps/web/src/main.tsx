import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import '@/app/install.ts'
import { App } from '@/app/App.tsx'
import { recordServiceWorkerError } from '@/app/serviceWorker.ts'
import { applyTheme, watchSystemTheme } from '@/app/theme.ts'
import { setUpdateChecker, UPDATE_CHECK_MS } from '@/app/updates.ts'
import { toast } from '@/components/Toast.tsx'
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
  let prompted = false
  const update = registerSW({
    // Typically an untrusted certificate (see app/serviceWorker.ts); the Connection check
    // explains it.
    onRegisterError: recordServiceWorkerError,
    onNeedRefresh() {
      if (prompted) return
      prompted = true
      toast('Update available', {
        duration: 0,
        action: { label: 'Reload', onClick: () => void update(true) },
      })
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return
      const check = async (): Promise<void> => {
        await registration.update()
      }
      setUpdateChecker(check)
      setInterval(() => void check().catch(() => undefined), UPDATE_CHECK_MS)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void check().catch(() => undefined)
      })
    },
  })
}
