/**
 * Templates: apply a trending reel skeleton to the media already in this project (one undo
 * step), or start a new project from it with the same media.
 */
import {
  applyTemplate,
  fitMusicToPicture,
  formatTimecode,
  type Asset,
  type Project,
} from '@reelforge/core'
import { LayoutTemplate } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useCreateProject, useTrends } from '@/api/queries.ts'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { Button } from '@/components/Button.tsx'
import { toast } from '@/components/Toast.tsx'
import { listTemplates, type TemplateEntry } from '@/lib/packs.ts'
import type { Packs } from '@/api/schemas.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { usePacksData } from '../hooks.ts'
import { describeError, edit } from '../model/commands.ts'
import { findRef } from '../model/catalog.ts'
import { mainMediaClips } from '../model/draft.ts'
import { StillPreview } from '../LookPreview.tsx'
import { PackText } from '../PackText.tsx'
import { Gallery, Hint, PackThumb, PanelBody, Tile } from '../ui.tsx'

/** Distinct assets of the main track, in timeline order (the template's slot fillers). */
export const templateMedia = (p: Project, assets: Readonly<Record<string, Asset>>): Asset[] => {
  const seen = new Set<string>()
  const out: Asset[] = []
  for (const c of mainMediaClips(p)) {
    const a = assets[c.assetId]
    if (a && !seen.has(a.id)) {
      seen.add(a.id)
      out.push(a)
    }
  }
  return out
}

/**
 * Replaces the project's content with `template` filled by `media`, keeping identity
 * (id, name, created date, revision) so sync and history treat it as an edit.
 */
export const applyTemplateInPlace = (
  d: Project,
  entry: TemplateEntry,
  media: readonly Asset[],
  manifests: Parameters<typeof applyTemplate>[2]['packs'],
  assets: Readonly<Record<string, Asset>> = {},
): void => {
  // Templates only name a sound, they bring none: the song and any voice-over stay.
  const sound = d.tracks.filter((t) => t.kind === 'audio' && t.clips.length > 0)
  const next = applyTemplate(entry.template, media, { packs: manifests, name: d.name })
  d.settings = next.settings
  d.tracks = sound.length
    ? [...next.tracks.filter((t) => t.kind !== 'audio' || t.clips.length > 0), ...sound]
    : next.tracks
  fitMusicToPicture(d, assets)
  // Beat marks belong to the song.
  if (!sound.length) d.markers = next.markers
  d.templateRef = entry.ref
  // Captions are timeline-timed: the template re-cuts everything, so old words would be
  // out of sync. The template's caption style (if any) replaces them; auto captions re-run
  // instantly because transcripts are cached per asset on the host.
  if (next.captions) d.captions = next.captions
  else delete d.captions
}

/** The reel's own photo with the template's look and opening line. */
function TemplateStill({
  entry,
  packs,
  assetId,
}: {
  entry: TemplateEntry
  packs: Packs | undefined
  assetId: string | undefined
}) {
  // Refs inside a pack may leave out the pack's own id.
  const full = (ref: string | undefined) =>
    ref === undefined || ref.includes('/') ? ref : `${entry.packId}/${ref}`
  const { slots } = entry.template
  const filter = findRef(packs, 'filters', full(slots.find((s) => s.filter)?.filter))
  const line = slots.find((s) => s.text)?.text
  const style = findRef(packs, 'textPresets', full(line?.preset))?.item.style
  return (
    <StillPreview
      assetId={assetId}
      lutPath={filter && `${filter.packId}/${filter.item.lut}`}
      fallback={
        entry.thumbPath ? (
          <PackThumb path={entry.thumbPath} />
        ) : (
          <LayoutTemplate size={24} strokeWidth={1.75} className="text-muted" />
        )
      }
    >
      {line && style && (
        <PackText textStyle={style} scale={0.11} className="px-1 text-center" ariaHidden>
          {line.text}
        </PackText>
      )}
    </StillPreview>
  )
}

export function TemplatesPanel() {
  const packs = usePacksData()
  const trends = useTrends()
  const templates = listTemplates(packs, trends.data)
  const project = useEditor((s) => s.project)
  const stills = project ? [...new Set(mainMediaClips(project).map((c) => c.assetId))] : []
  const [picked, setPicked] = useState<TemplateEntry | null>(null)
  const navigate = useNavigate()
  const create = useCreateProject()

  const media = () => {
    const s = editorStore.getState()
    return s.project ? templateMedia(s.project, s.assets) : []
  }

  const useHere = (entry: TemplateEntry) => {
    const m = media()
    if (m.length === 0) {
      toast('Add your clips first', { description: 'Templates fill their slots with your media.' })
      return
    }
    const done = edit(`Template: ${entry.template.name}`, (d) => {
      applyTemplateInPlace(d, entry, m, packs?.manifests ?? [], editorStore.getState().assets)
      return true
    })
    if (done) {
      setPicked(null)
      toast.success(`Applied ${entry.template.name}`)
    }
  }

  const startNew = async (entry: TemplateEntry) => {
    try {
      const project = await create.mutateAsync({
        name: entry.template.name,
        templateRef: entry.ref,
        assetIds: media().map((a) => a.id),
      })
      setPicked(null)
      void navigate(`/p/${project.id}`)
    } catch (err) {
      toast.error("Couldn't create the project", describeError(err))
    }
  }

  return (
    <PanelBody>
      {templates.length === 0 ? (
        <Hint>Templates arrive with trend packs — sync packs in Settings.</Hint>
      ) : (
        <Gallery label="Templates">
          {templates.map((t, i) => (
            <Tile
              key={t.ref}
              label={t.template.name}
              aspect="portrait"
              onClick={() => setPicked(t)}
              badge={
                <>
                  {t.fresh && (
                    <span className="absolute top-1 left-1 rounded-sm bg-black/60 px-1 text-[10px] font-medium text-white">
                      New today
                    </span>
                  )}
                  <span className="absolute right-1 bottom-1 rounded-sm bg-black/60 px-1 text-[10px] text-white tabular-nums">
                    {t.template.slots.length} · {formatTimecode(t.duration, false)}
                  </span>
                </>
              }
            >
              <TemplateStill
                entry={t}
                packs={packs}
                assetId={stills.length ? stills[i % stills.length] : undefined}
              />
            </Tile>
          ))}
        </Gallery>
      )}
      <AdaptiveModal
        open={picked !== null}
        onClose={() => setPicked(null)}
        title={picked?.template.name ?? 'Template'}
        snapPoints={[0.5]}
      >
        {picked && (
          <div className="flex flex-col gap-4 py-2">
            {picked.template.description && (
              <p className="text-sm text-muted">{picked.template.description}</p>
            )}
            <p className="text-sm">
              {picked.template.slots.length} clips · {formatTimecode(picked.duration, false)}
              {picked.template.musicHint ? ` · Sound: ${picked.template.musicHint.title}` : ''}
            </p>
            <Button variant="primary" block onClick={() => useHere(picked)}>
              Use with my clips
            </Button>
            <Button
              block
              variant="ghost"
              loading={create.isPending}
              onClick={() => void startNew(picked)}
            >
              New project from template
            </Button>
          </div>
        )}
      </AdaptiveModal>
    </PanelBody>
  )
}
