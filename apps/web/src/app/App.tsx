import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createBrowserRouter, RouterProvider } from 'react-router'
import { api, auth } from '@/api/index.ts'
import { startPersistence } from '@/api/persist.ts'
import { createQueryClient, prefetchRoute } from '@/api/queries.ts'
import { installBack } from '@/lib/back.ts'
import { yieldBackground } from './background.ts'
import { forgetHost } from './forget.ts'
import { routes } from './routes.tsx'

// Listens before the router does: the history entries of open sheets are not its business.
installBack(() => router.state.location.key)
const router = createBrowserRouter(routes)

// A 401 anywhere means the token was revoked or expired: drop it; RequireAuth re-pairs.
api.onUnauthorized = () => auth.clear()

/** The app's query client, warmed from (and persisted to) IndexedDB. */
const createAppQueryClient = () => {
  const qc = createQueryClient()
  yieldBackground()
  startPersistence(qc)
  if (auth.token) prefetchRoute(qc, location.pathname)
  // Unpaired, by a 401 or in Settings: what this device kept of the host goes with the token.
  auth.subscribe(() => {
    if (!auth.token) void forgetHost(qc)
  })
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
