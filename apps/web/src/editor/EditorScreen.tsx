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
import { useEffect, useRef } from 'react'
import { useParams, useNavigate } from 'react-router'
import { ApiError } from '@/api/index.ts'
import { Button } from '@/components/Button.tsx'
import { EmptyState } from '@/components/EmptyState.tsx'
import { AdaptiveModal } from '@/components/Dialog.tsx'
import { Sheet } from '@/components/Sheet.tsx'
import { Splash } from '@/app/Splash.tsx'
import { cn } from '@/lib/cn.ts'
import { useIsDesktop } from '@/lib/useMediaQuery.ts'
import { editorStore } from '@/state/editorStore.ts'
import { useActivePanel } from '@/state/selectors.ts'
import { Inspector } from './inspector/index.tsx'
import {
  DESKTOP_CHAT_WIDTH,
  DESKTOP_INSPECTOR_WIDTH,
  DESKTOP_LIBRARY_WIDTH,
  DESKTOP_TIMELINE_HEIGHT,
  MEDIA_PANEL,
  MOBILE_TIMELINE_VH,
} from './layout.ts'
import { ImportBar } from './ImportBar.tsx'
import { MediaLibrary } from './media/MediaLibrary.tsx'
import { useEditorMode } from './mode.ts'
import { DockedPanel, ToolPanels, watchPanelSelection } from './panels/index.tsx'
import { ROOT_PANEL } from './panels/panelIds.ts'
import { panelDef } from './panels/registry.tsx'
import { useProjectSession } from './session.ts'
import { useEditorShortcuts } from './shortcuts.ts'
import { Timeline } from './timeline/index.tsx'
import { TopBar } from './TopBar.tsx'
import { AutoEditResultBar } from './chat/AutoEditResult.tsx'
import { ReelChat } from './chat/ReelChat.tsx'
import { ShotStrip } from './chat/ShotStrip.tsx'
import { useAutoEditLauncher } from './panels/ai/autoedit/session.ts'
import { useQuickToolLauncher } from './panels/ai/pendingTool.ts'
import { useAutoInsertUploads } from './useAutoInsertUploads.ts'
import { PreviewArea } from './viewer/PreviewArea.tsx'

export function EditorScreen() {
  const { projectId = '' } = useParams()
  const session = useProjectSession(projectId)
  useAutoInsertUploads(projectId)
  useAutoEditLauncher(projectId)

  if (session.status === 'error') return <SessionError error={session.error} />
  if (session.status === 'loading') return <Splash />
  return <EditorShell />
}

/** Mounted only once the project is in the store, so slots can assume `project !== null`. */
function EditorShell() {
  useEditorShortcuts()
  useQuickToolLauncher()
  const desktop = useIsDesktop()
  const mode = useEditorMode()
  return (
    <div className="flex h-full flex-col bg-canvas pt-safe pr-safe pl-safe" data-testid="editor">
      <TopBar />
      <ImportBar />
      <AutoEditResultBar />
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
  const chat = (
    <div className={cn('flex min-h-0 flex-1 flex-col', tool && 'hidden')}>
      <ReelChat />
    </div>
  )
  return (
    <div
      className={cn('flex min-h-0 flex-1', !desktop && 'flex-col short-wide:flex-row')}
      data-testid="ai-mode"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas short-wide:pb-safe">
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
            <div className="shrink-0 bg-surface pb-safe short-wide:flex short-wide:w-1/2 short-wide:flex-col short-wide:justify-end short-wide:bg-transparent">
              <DockedPanel key={panel} panel={panel!} />
            </div>
          )}
          <div
            className={cn(
              // Leave a usable picture above the transport and shot strip on short phones.
              // The list and tool trays can scroll independently.
              'h-[calc(var(--rf-app-h,100dvh)*0.42)] max-h-[min(calc(var(--rf-app-h,100dvh)*0.62),max(208px,calc(var(--rf-app-h,100dvh)-275px)))] shrink-0 flex-col rounded-t-sheet border-t border-line bg-surface pt-3 pb-safe [@media(max-height:640px)]:pt-1 has-[[data-testid=chat-first-edit]]:h-auto has-[[data-testid=chat-tray]]:h-auto',
              'short-wide:h-full short-wide:max-h-full short-wide:w-1/2 short-wide:rounded-none short-wide:border-l',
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
          <h2 className="flex h-14 shrink-0 items-center border-b border-line px-4 text-headline">
            Media
          </h2>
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
  return (
    <div className="flex min-h-0 flex-1 flex-col short-wide:flex-row">
      {/* "Add media" lives in the timeline (the "+" on the main track) and the empty stage. */}
      <PreviewArea className="min-h-0 flex-1 short-wide:pb-safe" />
      <div className="contents short-wide:flex short-wide:w-1/2 short-wide:flex-col short-wide:justify-end short-wide:border-l short-wide:border-line">
        <div
          className={cn(
            'shrink-0 overflow-hidden border-t border-line bg-surface short-wide:flex-1',
            docked && 'hidden',
          )}
          style={{ height: `calc(var(--rf-app-h, 100dvh) * ${MOBILE_TIMELINE_VH})` }}
          data-slot="timeline"
        >
          <Timeline />
        </div>
        <div
          className={cn(
            'relative shrink-0 bg-surface pb-safe short-wide:max-h-full short-wide:overflow-y-auto',
            !docked && 'hairline-t',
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
        title={notFound ? 'Project not found' : "Couldn't open this project"}
        description={notFound ? 'It may have been deleted on another device.' : error.message}
        action={
          <Button variant="primary" onClick={() => void navigate('/')}>
            Back to projects
          </Button>
        }
      />
    </div>
  )
}
