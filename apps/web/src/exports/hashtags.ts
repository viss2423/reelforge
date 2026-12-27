/** Hashtags for the open reel: what its pictures show and its creator wrote (core's rule). */
import { readReel, reelHashtags, type Asset, type Project } from '@reelforge/core'
import { useMemo } from 'react'
import { mainMediaClips } from '@/editor/panels/model/draft.ts'
import { useEditor } from '@/state/selectors.ts'

export const hashtagsFor = (
  project: Project,
  assets: Readonly<Record<string, Asset>>,
  other: {
    suggested?: readonly string[] | undefined
    trending?: readonly string[] | undefined
  } = {},
): string[] => {
  const used = [...new Set(mainMediaClips(project).map((c) => c.assetId))].flatMap((id) =>
    assets[id] ? [assets[id]] : [],
  )
  return reelHashtags({
    ...other,
    // Too few for a story still show something.
    read: readReel(used) ?? {
      pictures: used.flatMap((a) => (a.read?.seen ? [{ read: a.read }] : [])),
    },
    // Only what the creator typed or said: a line the app wrote says nothing about the reel.
    written: [
      ...project.tracks.flatMap((t) =>
        t.clips.flatMap((c) => (c.type === 'text' && !c.origin ? [c.text] : [])),
      ),
      (project.captions?.words ?? []).map((w) => w.text).join(' '),
    ],
  })
}

export const useHashtags = (
  suggested?: readonly string[],
  trending?: readonly string[],
): string[] => {
  const project = useEditor((s) => s.project)
  const assets = useEditor((s) => s.assets)
  return useMemo(
    () => (project ? hashtagsFor(project, assets, { suggested, trending }) : []),
    [project, assets, suggested, trending],
  )
}
