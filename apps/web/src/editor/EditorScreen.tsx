/**
 * Editor route (/p/:projectId). Owns the session (load → autosave → live sync), keyboard
 * shortcuts and the responsive shell; the timeline, tool panels and inspector plug into
 * the slots documented in ./README.md.
 *
 *  Phone (< 1024 px)                 Desktop (≥ 1024 px)
 *  ┌───────────────────┐             ┌──────────────────────────────────────────┐
 *  │ TopBar            │             │ TopBar                                   │
 *  │ Preview + Transport│            ├─────────┬────────────────────┬───────────┤
 *  ├───────────────────┤             │ Media   │ Preview + Transport│ Inspector │
 *  │ Timeline slot     │             │ library │                    │ slot      │
 *  ├───────────────────┤             ├─────────┴────────────────────┴───────────┤
 *  │ ToolPanels slot   │             │ ToolPanels slot (desktop strip)          │
 *  └───────────────────┘             │ Timeline slot                            │
 *   + media Sheet                    └──────────────────────────────────────────┘
 *
 * That is Pro mode. In AI mode (the default, see ./mode.ts) there is only the preview, the
 * numbered shots and the chat; a tool opened from the chat takes the chat's place until it
 * is closed.
 */
import { FileQuestion, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router'
import { ApiError } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { Sheet } from '@/components/Sheet.tsx'
import { Splash } from '@/app/Splash.tsx'
import { cn } from '@/lib/cn.ts'
import { useAppHeight } from '@/lib/keyboard.ts'
import { useIsDesktop, useMediaQuery } from '@/lib/useMediaQuery.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useActivePanel, useProjectId } from '@/state/selectors.ts'
import { Inspector } from './inspector/index.tsx'
import {
  DESKTOP_CHAT_WIDTH,
  DESKTOP_INSPECTOR_WIDTH,
  DESKTOP_LIBRARY_WIDTH,
  DESKTOP_TIMELINE_HEIGHT,
  MEDIA_PANEL,
  timelineHeight,
} from './layout.ts'
import { ImportBar } from './ImportBar.tsx'
import { MediaLibrary } from './media/MediaLibrary.tsx'
import { useEditorMode } from './mode.ts'
import { DockedPanel, ToolPanels, watchPanelSelection } from './panels/index.tsx'
import { ROOT_PANEL } from './panels/panelIds.ts'
import { panelDef } from './panels/registry.tsx'
import { useProjectSession } from './session.ts'
import { useEditorShortcuts } from './shortcuts.ts'
import { restoreSong } from './soundPreview.ts'
import { Timeline, useTimelineNeed } from './timeline/index.tsx'
import { TopBar } from './TopBar.tsx'
import { AutoEditResultBar } from './chat/AutoEditResult.tsx'
import { ReelChat } from './chat/ReelChat.tsx'
import { SHOT_STRIP, ShotStrip } from './chat/ShotStrip.tsx'
import { useHostReel } from './panels/ai/autoedit/host.ts'
import { useAutoEditLauncher } from './panels/ai/autoedit/session.ts'
import { useQuickToolLauncher } from './panels/ai/pendingTool.ts'
import { useAutoInsertUploads } from './useAutoInsertUploads.ts'
import { PreviewArea } from './viewer/PreviewArea.tsx'
import { useWorking } from './working.ts'

export function EditorScreen() {
  const { projectId = '' } = useParams()
  const session = useProjectSession(projectId)
  useAutoInsertUploads(projectId)
  useAutoEditLauncher(projectId)
  useHostReel(projectId, session.status === 'ready')
  useWorking(projectId)

  if (session.status === 'error') return <SessionError error={session.error} />
  if (session.status === 'loading') return <Splash />
  return <EditorShell />
}

/** Mounted only once the project is in the store, so slots can assume `project !== null`. */
function EditorShell() {
  const id = useProjectId()
  useEffect(() => {
    if (!id) return
    const ac = new AbortController()
    void restoreSong(id, ac.signal)
    return () => ac.abort()
  }, [id])
  useEditorShortcuts()
  useQuickToolLauncher()
  const desktop = useIsDesktop()
  const mode = useEditorMode()
  return (
    <div className="flex h-full flex-col bg-black pt-safe pr-safe pl-safe" data-testid="editor">
      {/* The picture and the bars around it are black in both themes; the controls are paper. */}
      <div data-theme="dark" className="contents text-fg">
        <TopBar />
        <ImportBar />
        <AutoEditResultBar />
      </div>
      {mode === 'ai' ? (
        <AiLayout desktop={desktop} />
      ) : desktop ? (
        <DesktopLayout />
      ) : (
        <MobileLayout />
      )}
    </div>
  )
}

const closeMedia = () => {
  const s = editorStore.getState()
  if (s.activePanel === MEDIA_PANEL) s.setActivePanel(null)
}

/** AI mode: the preview and the chat, nothing to learn. */
function AiLayout({ desktop }: { desktop: boolean }) {
  useEffect(() => watchPanelSelection(), [])
  const panel = useActivePanel()
  const tool = panel !== ROOT_PANEL.chat && panelDef(panel) !== undefined
  const vh = useAppHeight()
  const landscape = useMediaQuery('(min-width: 640px) and (max-height: 540px)')
  const [tray, setTray] = useState(false)
  const open = tool || tray
  const chat = (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', tool && 'hidden')}>
      <ReelChat grow={!desktop && !landscape} onTray={setTray} />
    </div>
  )
  return (
    <div
      className={cn('flex min-h-0 flex-1', !desktop && 'flex-col short-wide:flex-row')}
      data-testid="ai-mode"
    >
      <div
        data-theme="dark"
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas text-fg short-wide:pb-safe',
          // Short windows (a Safari tab): an open panel needs the shots' row more.
          open &&
            '[@media(max-height:800px)_and_(max-width:429px)]:[&>[data-testid=shot-strip]]:hidden',
        )}
      >
        <PreviewArea className="min-h-0 flex-1" />
        <ShotStrip />
      </div>
      {desktop ? (
        <aside
          className="flex shrink-0 flex-col overflow-y-auto border-l border-line bg-surface pt-3"
          style={{ width: `clamp(360px, 36vw, ${DESKTOP_CHAT_WIDTH}px)` }}
          aria-label="Assistant"
        >
          {tool && <Inspector />}
          {chat}
        </aside>
      ) : (
        <>
          {tool && (
            <div className="shrink-0 bg-surface pb-safe short-wide:flex short-wide:w-[58%] short-wide:flex-col short-wide:justify-end short-wide:bg-transparent">
              <DockedPanel key={panel} panel={panel!} rows={vh > 800 ? SHOT_STRIP : 0} />
            </div>
          )}
          <div
            className={cn(
              // As tall as what is in it: the field and the shortcuts, then the conversation,
              // which scrolls once the picture would get too small (ReelChat).
              'shrink-0 flex-col bg-surface',
              'short-wide:h-full short-wide:max-h-full short-wide:w-[58%] short-wide:border-l short-wide:border-line short-wide:pb-safe',
              tool ? 'hidden' : 'flex',
            )}
          >
            {chat}
          </div>
        </>
      )}
      <AdaptiveModal
        open={panel === MEDIA_PANEL}
        onClose={closeMedia}
        title="Media"
        snapPoints={[0.55, 0.92]}
      >
        <MediaLibrary intoReel onAdded={closeMedia} className="h-full" />
      </AdaptiveModal>
    </div>
  )
}

function DesktopLayout() {
  // The library is already open on desktop. Bring its file picker into view when
  // the timeline requests Media.
  const library = useRef<HTMLElement>(null)
  const panel = useActivePanel()
  useEffect(() => {
    if (panel !== MEDIA_PANEL) return
    const input = library.current?.querySelector<HTMLInputElement>('input[type=file]')
    if (input) {
      input.scrollIntoView?.({ block: 'nearest' })
      input.focus({ preventScroll: true })
    }
    closeMedia()
  }, [panel])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <aside
          ref={library}
          className="flex shrink-0 flex-col border-r border-line bg-surface"
          style={{ width: `clamp(256px, 24vw, ${DESKTOP_LIBRARY_WIDTH}px)` }}
        >
          <h2 className="flex h-14 shrink-0 items-center px-4 text-headline">Media</h2>
          <MediaLibrary className="flex-1" />
        </aside>
        <PreviewArea className="min-w-0 flex-1" />
        <aside
          className="shrink-0 overflow-y-auto border-l border-line bg-surface"
          style={{ width: `clamp(308px, 28vw, ${DESKTOP_INSPECTOR_WIDTH}px)` }}
          aria-label="Inspector"
          data-slot="inspector"
        >
          <Inspector />
        </aside>
      </div>
      <div className="shrink-0 border-t border-line bg-surface pb-safe">
        <div data-slot="tools">
          <ToolPanels variant="desktop" />
        </div>
        <div
          style={{ height: `clamp(142px, 32dvh, ${DESKTOP_TIMELINE_HEIGHT}px)` }}
          data-slot="timeline"
        >
          <Timeline />
        </div>
      </div>
    </div>
  )
}

function MobileLayout() {
  const panel = useActivePanel()
  // An open tool panel docks in the timeline's place (the timeline stays mounted, hidden, so
  // its zoom and scroll survive), and the preview keeps the rest of the screen.
  const docked = panelDef(panel) !== undefined
  const need = useTimelineNeed()
  return (
    <div className="flex min-h-0 flex-1 flex-col short-wide:flex-row">
      {/* "Add media" lives in the timeline (the "+" on the main track) and the empty stage. */}
      <PreviewArea className="min-h-0 flex-1 short-wide:pb-safe" />
      <div className="contents short-wide:flex short-wide:w-[58%] short-wide:flex-col short-wide:justify-end short-wide:border-l short-wide:border-line">
        <div
          className={cn(
            'shrink-0 overflow-hidden bg-surface short-wide:h-auto! short-wide:flex-1',
            docked && 'hidden',
          )}
          style={{ height: timelineHeight(need) }}
          data-slot="timeline"
        >
          <Timeline />
        </div>
        <div
          className={cn(
            'relative shrink-0 bg-surface pb-safe short-wide:max-h-full short-wide:overflow-y-auto',
          )}
          data-slot="tools"
        >
          <ToolPanels variant="mobile" />
        </div>
      </div>
      <Sheet
        open={panel === MEDIA_PANEL}
        onClose={closeMedia}
        title="Media"
        modal={false}
        snapPoints={[0.55, 0.92]}
      >
        <MediaLibrary onAdded={closeMedia} className="h-full" />
      </Sheet>
    </div>
  )
}

function SessionError({ error }: { error: Error }) {
  const navigate = useNavigate()
  const notFound = error instanceof ApiError && error.status === 404
  return (
    <div className="grid h-full place-items-center pt-safe pb-safe">
      <EmptyState
        icon={notFound ? <FileQuestion size={28} /> : <TriangleAlert size={28} />}
        title={notFound ? 'This reel is gone' : "Couldn't open this reel"}
        description={notFound ? 'It may have been deleted on another device.' : error.message}
        action={
          <Button variant="primary" onClick={() => void navigate('/')}>
            Back to your reels
          </Button>
        }
      />
    </div>
  )
}
