/**
 * The finish step after an export: the video, Share (the OS share sheet with the file, so
 * Instagram / TikTok / WhatsApp are one tap away), Download, and the post kit — caption and
 * hashtags from the copywriter, the trending sound to add in the app, and the cover image.
 */
import type { Job } from '@reelforge/core'
import { ClipboardCopy, Download, HardDriveDownload, ImageIcon, Music, Share2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '@/api/index.ts'
import { useTrends } from '@/api/queries.ts'
import { Button } from '@/components/Button.tsx'
import { Spinner } from '@/components/Spinner.tsx'
import { toast } from '@/components/Toast.tsx'
import { ExportPlayer } from '@/exports/ExportResult.tsx'
import { canShareFiles, canStreamSave, exportFileName, saveExportToDisk } from '@/exports/share.ts'
import { gettingLabel, shareLabels } from '@/exports/shareLabels.ts'
import { useShareExport } from '@/exports/useShareExport.ts'
import { cn } from '@/lib/cn.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useEditor } from '@/state/selectors.ts'
import { renderCover, sameCover, useCoverRender } from '../cover/cover.ts'
import { useLlmInstalled, copyText } from '../panels/ai/AiAssistant.tsx'
import { mainMediaClips } from '../panels/model/draft.ts'
import { startCopywriter, useCopyResult } from '../panels/ai/llmtools.ts'
import { useAiTask } from '../panels/ai/tasks.ts'
import { useAutoEditSession } from '../panels/ai/autoedit/session.ts'
import { ROOT_PANEL } from '../panels/panelIds.ts'
import { useSoundPreview } from '../soundPreview.ts'
import { creditsCaption, exportCredits } from '@/exports/credits.ts'
import { useHashtags } from '@/exports/hashtags.ts'
import { MusicCredits } from './MusicCredits.tsx'

/** Caption + hashtags as one paste-ready block. */
export const postText = (caption: string, hashtags: readonly string[], credits = ''): string =>
  [caption.trim(), credits && !caption.includes(credits) ? credits : '', hashtags.join(' ')]
    .filter(Boolean)
    .join('\n\n')

/** Prefer an explicit Instagram selection or the omitted timeline song over a suggestion. */
const useTrendingSound = (): string | undefined => {
  const projectId = useEditor((s) => s.project?.id)
  const chosen = useSoundPreview((s) => s.postingSong)
  const previewed = useSoundPreview((s) => s.sound)
  const omitted = useEditor((s) => {
    for (const t of s.project?.tracks ?? []) {
      if (t.muted) continue
      for (const c of t.clips) {
        if (c.type !== 'audio' || c.role !== 'music' || c.audio.muted || c.audio.volume <= 0)
          continue
        const asset = s.assets[c.assetId]
        if (asset?.music) return [asset.music.title, asset.music.artist].filter(Boolean).join(' — ')
        return (asset?.name ?? c.name)?.replace(/\.[a-z0-9]{2,5}$/i, '')
      }
    }
    return undefined
  })
  const edit = useAutoEditSession(projectId)?.result
  const trends = useTrends()
  const top = trends.data?.sounds[0]
  if (!chosen && omitted) return omitted
  const pick =
    chosen ?? previewed ?? (edit ? (edit.music?.imported ? undefined : edit.trendingSound) : top)
  if (!pick) return undefined
  const artist = 'artist' in pick ? pick.artist : undefined
  const name = 'title' in pick ? pick.title : (pick as { name: string }).name
  return artist ? `${name} — ${artist}` : name
}

function Row({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div className="flex items-center gap-3 border-t border-line py-3" data-testid={testId}>
      {children}
    </div>
  )
}

/** What goes under the post, as wide as it can be, and the button to take it along. */
function PostText({ text, what, label }: { text: string; what: string; label: string }) {
  return (
    <div
      className="flex flex-col items-start gap-3 border-t border-line py-3"
      data-testid="share-caption"
    >
      <p className="w-full text-small whitespace-pre-line text-fg [overflow-wrap:anywhere]">
        {text}
      </p>
      <Button
        size="sm"
        icon={<ClipboardCopy size={16} />}
        onClick={() => void copyText(text, what)}
        data-testid="share-copy-caption"
      >
        {label}
      </Button>
    </div>
  )
}

function CaptionRow({ credits }: { credits: string }) {
  const projectId = useEditor((s) => s.project?.id)
  const copy = useCopyResult(projectId)
  const llm = useLlmInstalled()
  const writing = useAiTask('copy')?.status === 'running'
  const trends = useTrends()
  const tags = useHashtags(copy?.hashtags, trends.data?.hashtags)
  if (copy) {
    const text = postText(copy.caption, tags, credits)
    return tags.length ? (
      <PostText text={text} what="Caption and hashtags" label="Copy caption + hashtags" />
    ) : (
      <PostText text={text} what="Caption" label="Copy caption" />
    )
  }
  if (llm)
    return (
      <Row testId="share-caption">
        <p className="min-w-0 flex-1 text-small text-muted">Caption and hashtags for your post</p>
        <Button
          size="sm"
          loading={writing}
          onClick={() => startCopywriter()}
          data-testid="share-write-caption"
        >
          Write caption
        </Button>
      </Row>
    )
  if (!tags.length) return null
  const text = postText('', tags, credits)
  return (
    <PostText
      text={text}
      what="Hashtags"
      label={credits ? 'Copy credit + hashtags' : 'Copy hashtags'}
    />
  )
}

function SoundRow({ sound }: { sound: string }) {
  return (
    <Row testId="share-sound">
      <Music size={18} className="shrink-0 text-muted" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-small text-muted">
          {canShareFiles()
            ? 'In Instagram, tap Add audio and paste. Copied when you share'
            : 'In Instagram, tap Add audio and search for'}
        </span>
        <span className="font-medium text-fg [overflow-wrap:anywhere]">{sound}</span>
      </span>
      <Button
        size="sm"
        variant="ghost"
        icon={<ClipboardCopy size={16} />}
        onClick={() => void copyText(sound, 'Sound name')}
      >
        Copy
      </Button>
    </Row>
  )
}

function CoverRow({ onClose }: { onClose: () => void }) {
  const projectId = useEditor((s) => s.project?.id)
  const cover = useEditor((s) => s.project?.cover)
  const render = useCoverRender(projectId)
  const fresh = render?.status === 'ready' && sameCover(render.cover, cover)
  useEffect(() => {
    // The export reflects the latest edit; so must the cover offered with it.
    if (!projectId || !cover || fresh || render?.status === 'rendering') return
    renderCover(projectId, cover).catch(() => undefined)
  }, [projectId, cover, fresh, render?.status])
  if (!projectId) return null
  if (!cover)
    return (
      <Row testId="share-cover">
        <ImageIcon size={18} className="shrink-0 text-muted" aria-hidden />
        <p className="min-w-0 flex-1 text-small text-muted">
          No cover chosen: the first frame is used.
        </p>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onClose()
            editorStore.getState().setActivePanel(ROOT_PANEL.cover)
          }}
          data-testid="share-choose-cover"
        >
          Choose cover
        </Button>
      </Row>
    )
  return (
    <Row testId="share-cover">
      {fresh && render?.version !== undefined ? (
        <img
          src={api.coverUrl(projectId, { thumb: true, v: render.version })}
          alt="Cover"
          className="aspect-[9/16] w-12 shrink-0 rounded-md object-cover"
        />
      ) : (
        <span className="grid aspect-[9/16] w-12 shrink-0 place-items-center rounded-md bg-surface-3">
          {render?.status === 'failed' ? <ImageIcon size={16} /> : <Spinner size={16} />}
        </span>
      )}
      <span className="min-w-0 flex-1 text-small text-muted">
        {render?.status === 'failed' ? 'The cover could not be rendered' : 'Reel cover'}
      </span>
      {fresh && render?.version !== undefined && (
        <a
          href={api.coverUrl(projectId, { download: true, v: render.version })}
          download
          data-testid="share-cover-download"
          className="inline-flex h-11 items-center gap-1.5 rounded-lg px-3 text-small font-medium text-fg bg-surface-2 hover:bg-surface-3"
        >
          <Download size={16} />
          Download cover
        </a>
      )}
    </Row>
  )
}

/** Share / Download / Save for the exported file. */
function FileActions({
  job,
  projectName,
  credits,
  sound,
}: {
  job: Job
  projectName: string
  credits: string
  sound: string | undefined
}) {
  const [saving, setSaving] = useState(false)
  const name = exportFileName(projectName, job.id)
  const share = canShareFiles()
  const save = !share && canStreamSave()
  // Just exported: sharing is what comes next, so the video is fetched ahead of the tap.
  const sharing = useShareExport(job, name, credits, { prefetch: true, copy: sound })
  const labels = shareLabels(share, sharing.tapAgain, gettingLabel(sharing.video))
  const saveToDisk = async () => {
    setSaving(true)
    try {
      if (await saveExportToDisk(job.id, name)) toast.success('Saved', name)
    } catch (err) {
      toast.error('Could not save', err instanceof Error ? err.message : undefined)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="flex w-full flex-wrap gap-2">
      {share && (
        <Button
          variant="primary"
          size="lg"
          className="w-full tabular-nums"
          icon={<Share2 size={20} />}
          onClick={sharing.share}
          data-testid="export-share"
        >
          {labels.share}
        </Button>
      )}
      <a
        href={api.exportFileUrl(job.id, true)}
        download={name}
        data-testid="export-download"
        className={cn(
          'inline-flex h-14 flex-1 items-center justify-center gap-2 rounded-xl font-semibold',
          share || save ? 'bg-surface-2 text-fg' : 'bg-accent text-accent-fg',
        )}
      >
        <Download size={20} />
        {labels.download}
      </a>
      {save && (
        <Button
          variant="primary"
          size="lg"
          className="flex-1"
          icon={<HardDriveDownload size={20} />}
          loading={saving}
          onClick={() => void saveToDisk()}
        >
          Save as…
        </Button>
      )}
    </div>
  )
}

export function ShareStep({
  musicIncluded,
  job,
  projectName,
  onClose,
}: {
  musicIncluded: boolean
  job: Job
  projectName: string
  onClose: () => void
}) {
  const poster = useEditor((s) => {
    const first = s.project ? mainMediaClips(s.project)[0] : undefined
    return first && api.posterUrl(first.assetId)
  })
  const suggested = useTrendingSound()
  const lines = exportCredits(job.result)
  const credits = creditsCaption(lines)
  const sound = !musicIncluded && !credits ? suggested : undefined
  return (
    <div className="flex flex-col gap-4" data-testid="export-done">
      <div className="flex justify-center">
        <ExportPlayer job={job} poster={poster} className="h-[44dvh]" />
      </div>
      <FileActions job={job} projectName={projectName} credits={credits} sound={sound} />
      <section aria-label="Post kit" className="flex flex-col" data-testid="share-kit">
        <h3 className="mb-3 text-headline">For your post</h3>
        <CaptionRow credits={credits} />
        {sound && <SoundRow sound={sound} />}
        <CoverRow onClose={onClose} />
      </section>
      <MusicCredits saved={lines} />
      {credits && (
        <p className="text-xs text-muted">
          Credits are included when you copy the caption. Some apps skip shared text. Check the
          caption in Instagram before posting.
        </p>
      )}
    </div>
  )
}
