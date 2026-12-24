/**
 * Trends that suit this reel, each shown as the person's own pictures in that trend's rhythm.
 * Before the first edit a tap makes the reel that way; after Auto edit it re-cuts the same
 * edit (one undo step), and a second tap goes back. Nothing is shown when none fits.
 */
import {
  footageOf,
  RECIPE_REF,
  readRecipes,
  recipeTemplate,
  suggestRecipes,
  type RecipePick,
} from '@reelforge/core'
import { useMemo, useState } from 'react'
import { useStore } from 'zustand'
import { api } from '@/api/index.ts'
import { useTrends } from '@/api/queries.ts'
import { cn } from '@/lib/cn.ts'
import { platformLabel } from '@/lib/trends.ts'
import { useEditor, useEditorShallow } from '@/state/selectors.ts'
import { autoEditChoice, useStartAutoEdit } from '../panels/ai/AiAssistant.tsx'
import {
  remixAutoEdit,
  useAutoEditOnTop,
  useAutoEditSession,
} from '../panels/ai/autoedit/session.ts'
import { useAnyAiRunning } from '../panels/ai/tasks.ts'
import { mainMediaClips } from '../panels/model/draft.ts'

const NONE: never[] = []
/** Enough shots to see the rhythm; more would be slivers. */
const SHOTS = 5

export function TrendRow() {
  const { data } = useTrends()
  const clips = useEditorShallow((s) => (s.project ? mainMediaClips(s.project) : NONE))
  const assets = useEditor((s) => s.assets)
  const session = useAutoEditSession(useEditor((s) => s.project?.id))
  const onTop = useAutoEditOnTop()
  const choice = useStore(autoEditChoice)
  const busy = useAnyAiRunning()
  const start = useStartAutoEdit()
  const [now] = useState(Date.now)
  const recipes = useMemo(() => readRecipes(data?.recipes), [data?.recipes])
  const vibe = session?.result.style ?? choice.vibe
  const picks = useMemo(() => {
    const media = clips.flatMap((c) => assets[c.assetId] ?? [])
    return suggestRecipes(recipes, media.map(footageOf), { vibe, length: choice.seconds, now })
  }, [recipes, clips, assets, vibe, choice.seconds, now])
  const choices = session?.result.creativeChoices
  if (!picks.length || (session && (!choices || !onTop))) return null
  const pick = ({ recipe }: RecipePick, on: boolean) => {
    if (!session) start(recipe)
    else if (!on) remixAutoEdit({ recipe })
    else if (session.previousCombination) remixAutoEdit(session.previousCombination)
  }
  return (
    <div
      role="group"
      aria-label="Trends for these pictures"
      data-testid="trend-row"
      className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 py-0.5"
    >
      {picks.map((p) => {
        const on = choices?.templateRef === RECIPE_REF + p.recipe.id
        const slots = recipeTemplate(p.recipe, clips.length).slots
        return (
          <button
            key={p.recipe.id}
            type="button"
            aria-pressed={on}
            disabled={busy}
            onClick={() => pick(p, on)}
            data-testid="trend-pick"
            className="flex w-36 shrink-0 flex-col gap-1.5 text-left disabled:opacity-50"
          >
            <span
              className={cn(
                'flex h-16 w-full gap-px overflow-hidden rounded-md bg-surface-2',
                on && 'ring-2 ring-accent',
              )}
            >
              {clips.slice(0, SHOTS).map((c, i) => (
                <span
                  key={c.id}
                  className="min-w-0 basis-0 overflow-hidden"
                  style={{ flexGrow: slots[i]!.duration }}
                >
                  {assets[c.assetId]?.thumbnails === 'ready' && (
                    <img
                      src={api.posterUrl(c.assetId)}
                      alt=""
                      draggable={false}
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                  )}
                </span>
              ))}
            </span>
            <span className="w-full min-w-0">
              <span className="block truncate text-small font-medium text-fg">{p.recipe.name}</span>
              <span className="block truncate text-small text-muted">
                {p.reason ?? `On ${p.recipe.platforms.map(platformLabel).join(' and ')}`}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
