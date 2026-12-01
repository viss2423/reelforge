/**
 * "Make another reel from these": a new project with the same photos and videos (nothing is
 * uploaded again), cut by Auto edit in a style of your choice, or just the clips.
 */
import { Clapperboard } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/api/index.ts'
import { qk } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { SegmentedControl } from '@/components/SegmentedControl.tsx'
import { toast } from '@/components/Toast.tsx'
import { Chips } from '../panels/ui.tsx'
import { TARGETS, type TargetSeconds } from '../panels/ai/autoedit/flow.ts'
import { queueAutoEdit } from '../panels/ai/autoedit/session.ts'
import { VIBES } from '../panels/ai/autoedit/style.ts'

const STYLE_OPTIONS = [
  ...VIBES.map((v) => ({ value: v.id, label: v.label })),
  { value: 'none', label: 'Just the clips' },
]

export function RemakeSheet({
  projectId,
  projectName,
  open,
  onClose,
}: {
  projectId: string
  projectName: string
  open: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [vibe, setVibe] = useState<string>(VIBES[1]?.id ?? 'energetic')
  const [target, setTarget] = useState<string>('30')
  const [busy, setBusy] = useState(false)

  const go = async () => {
    setBusy(true)
    try {
      const p = await api.remakeProject(projectId)
      if (vibe !== 'none') queueAutoEdit(p.id, { target: Number(target) as TargetSeconds, vibe })
      void qc.invalidateQueries({ queryKey: qk.projects })
      onClose()
      void navigate(`/p/${p.id}`)
    } catch (err) {
      toast.error('Could not make another reel', err instanceof Error ? err.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AdaptiveModal
      open={open}
      onClose={onClose}
      title="Make another reel"
      description={`Uses the photos and videos of “${projectName}”. Nothing is uploaded again.`}
      locked={busy}
      footer={
        <Button
          variant="primary"
          size="lg"
          block
          icon={<Clapperboard size={18} strokeWidth={1.75} />}
          loading={busy}
          onClick={() => void go()}
          data-testid="remake-start"
        >
          Make it
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <span className="text-overline text-muted">Style</span>
          <Chips label="Style" options={STYLE_OPTIONS} value={vibe} onChange={setVibe} />
        </div>
        {vibe !== 'none' && (
          <div className="flex flex-col gap-2">
            <span className="text-overline text-muted">Length</span>
            <SegmentedControl
              label="Length"
              size="sm"
              options={TARGETS.map((t) => ({ value: String(t), label: `${t} s` }))}
              value={target}
              onChange={setTarget}
            />
          </div>
        )}
      </div>
    </AdaptiveModal>
  )
}
