import { TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { isRouteErrorResponse, useRouteError } from 'react-router'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { couldNotLoad, reloadForMissingFile } from './missingFile.ts'
import { Splash } from './Splash.tsx'

/** Last-resort error screen (render errors); a part missing after an update reloads instead. */
export function RouteError() {
  const err = useRouteError()
  const [looking, setLooking] = useState(() => couldNotLoad(err))
  useEffect(() => {
    void reloadForMissingFile(err).then((reloads) => reloads || setLooking(false))
  }, [err])
  if (looking) return <Splash />
  const message = isRouteErrorResponse(err)
    ? `${err.status} ${err.statusText}`
    : err instanceof Error
      ? err.message
      : 'Unknown error'
  return (
    <div className="grid h-full place-items-center pt-safe pb-safe">
      <EmptyState
        tone="danger"
        icon={<TriangleAlert />}
        title="Something went wrong"
        description={<span className="tabular-nums text-xs break-all">{message}</span>}
        action={
          <div className="flex gap-2">
            <Button onClick={() => location.reload()}>Reload</Button>
            <Button variant="primary" onClick={() => location.assign('/')}>
              Go home
            </Button>
          </div>
        }
      />
    </div>
  )
}
