/** The switch for "Your reel is ready" on this device. */
import { useState } from 'react'
import { api } from '@/api/index.ts'
import { turnPushOff, turnPushOn, usePushState, type PushState } from '@/app/push.ts'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { Row, Switch } from './kit.tsx'

const HINT: Record<PushState, string> = {
  unsupported: '',
  install: 'Add the app to the Home Screen first',
  blocked: "Turned off in this device's settings",
  off: 'When a reel or an export is finished',
  on: 'When a reel or an export is finished',
}

const say = (title: string) => (e: unknown) =>
  toast.error(title, e instanceof Error ? e.message : undefined)

export function Notifications() {
  const state = usePushState()
  const [busy, setBusy] = useState(false)
  if (state === 'unsupported') return null
  const run = (work: Promise<unknown>, failed: string) => {
    setBusy(true)
    work.catch(say(failed)).finally(() => setBusy(false))
  }
  const test = async () => {
    const { sent } = await api.pushTest()
    if (!sent) throw new Error('The notification service did not take it')
  }
  return (
    <>
      <Row label="Notifications" hint={HINT[state]}>
        {(state === 'on' || state === 'off') && (
          <Switch
            label="Notifications"
            checked={state === 'on'}
            disabled={busy}
            onChange={(on) => run(on ? turnPushOn() : turnPushOff(), 'Could not change it')}
          />
        )}
      </Row>
      {state === 'on' && (
        <Row label="Try it">
          <Button size="sm" disabled={busy} onClick={() => run(test(), 'Could not send it')}>
            Send one
          </Button>
        </Row>
      )}
    </>
  )
}
