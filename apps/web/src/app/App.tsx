import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { api, auth } from '@/api/index.ts'
import { idbPersistStorage, persistQueryCache, restoreQueryCache } from '@/api/persist.ts'
import { createQueryClient } from '@/api/queries.ts'
import { installBack } from '@/lib/back.ts'
import { routes } from './routes.tsx'

// Listens before the router does: the history entries of open sheets are not its business.
installBack(() => router.state.location.key)
const router = createBrowserRouter(routes)

// A 401 anywhere means the token was revoked or expired: drop it (and the cached server
// state of the host it belonged to); RequireAuth re-pairs.
api.onUnauthorized = () => {
  auth.clear()
  void idbPersistStorage.clear()
}

/** The app's query client, warmed from (and persisted to) IndexedDB. */
const createAppQueryClient = () => {
  const qc = createQueryClient()
  void restoreQueryCache(qc).finally(() => persistQueryCache(qc))
  return qc
}

/** App root: server-state cache + router. */
export function App() {
  const [queryClient] = useState(createAppQueryClient)
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
