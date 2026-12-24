/**
 * The chat's context: chips about the selected clip or text (each must be read by the
 * on-device keyword parser alone, as the intent it promises), the one-tap tool for asks chat
 * can't do, and the docked panel's snap heights.
 */
import { parseChatRequest, Project, sec, type Clip } from '@reelforge/core'
import { describe, expect, it } from 'vitest'
import { alternativeFor, mergeChips, selectionChips } from '@/editor/chat/context.ts'
import { dockHeights, DOCK_MAX } from '@/editor/panels/DockPanel.tsx'
import { dockRoom } from '@/editor/layout.ts'
import { CLIP_PANEL, ROOT_PANEL } from '@/editor/panels/panelIds.ts'

const project = Project.parse({
  id: 'p',
  name: 'P',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  revision: 1,
  tracks: [
    {
      id: 'main',
      kind: 'main',
      clips: [
        { id: 'v1', type: 'video', assetId: 'a1', start: 0, duration: sec(3) },
        { id: 'v2', type: 'video', assetId: 'a2', start: sec(3), duration: sec(3) },
        { id: 'i3', type: 'image', assetId: 'a3', start: sec(6), duration: sec(3) },
      ],
    },
    {
      id: 'text',
      kind: 'text',
      clips: [
        {
          id: 't1',
          type: 'text',
          text: 'A very long title that goes on and on past forty characters',
          start: 0,
          duration: sec(2),
        },
      ],
    },
    { id: 'audio', kind: 'audio', clips: [] },
  ],
})
const clip = (id: string): Clip => project.tracks.flatMap((t) => t.clips).find((c) => c.id === id)!

describe('selectionChips', () => {
  it('offers nothing without a selection', () => {
    expect(selectionChips(project, undefined)).toEqual([])
  })

  it('addresses the selected main-track clip by its number', () => {
    const chips = selectionChips(project, clip('v2'))
    expect(chips.map((c) => c.label)).toEqual([
      'Slow motion on this clip',
      'Speed this clip up',
      'Shorten this clip',
      'Move this clip first',
    ])
    const intents = chips.map((c) => parseChatRequest(c.send!)[0])
    expect(intents).toEqual([
      { kind: 'clipSpeed', index: 2, factor: 0.5 },
      { kind: 'clipSpeed', index: 2, factor: 1.5, relative: true },
      { kind: 'clipTrim', index: 2 },
      { kind: 'clipMove', index: 2, to: 'start' },
    ])
  })

  it('offers no speed for a photo and no "move first" for the first clip', () => {
    expect(selectionChips(project, clip('i3')).map((c) => c.label)).not.toContain(
      'Slow motion on this clip',
    )
    const first = selectionChips(project, clip('v1'))
    expect(first.map((c) => c.label)).not.toContain('Move this clip first')
    expect(first.map((c) => parseChatRequest(c.send!)[0]?.kind)).not.toContain(undefined)
  })

  it('names the selected text in short labels and finds it by its words', () => {
    const chips = selectionChips(project, clip('t1'))
    expect(chips.map((c) => c.label)).toEqual([
      'Move “A very long title…” to the top',
      'Move “A very long title…” to the bottom',
      'Remove “A very long title…”',
    ])
    const [top, bottom, remove] = chips.map((c) => parseChatRequest(c.send!)[0])
    expect(top).toMatchObject({ kind: 'textMove', to: 'top' })
    expect(bottom).toMatchObject({ kind: 'textMove', to: 'bottom' })
    expect(remove).toMatchObject({ kind: 'removeText' })
    const query = (top as { query: string }).query
    expect(clip('t1').type === 'text' && clip('t1')).toMatchObject({
      text: expect.stringContaining(query),
    })
  })

  it('puts the selection first and drops repeats', () => {
    const merged = mergeChips([{ label: 'A' }, { label: 'B' }], [{ label: 'B' }, { label: 'C' }])
    expect(merged.map((c) => c.label)).toEqual(['A', 'B', 'C'])
  })
})

describe('alternativeFor', () => {
  it('opens the tool that does what chat cannot', () => {
    expect(alternativeFor('add a sticker')).toEqual({
      label: 'Open Stickers',
      panel: ROOT_PANEL.stickers,
    })
    expect(alternativeFor('remove the background noise')).toMatchObject({ aiTool: 'voice' })
  })

  it('offers clip tools only with a clip that has them selected', () => {
    expect(alternativeFor('make it louder')).toBeUndefined()
    expect(alternativeFor('make it louder', clip('v1'))).toEqual({
      label: 'Open Volume',
      panel: CLIP_PANEL.volume,
    })
    expect(alternativeFor('change the font colour', clip('t1'))).toMatchObject({
      panel: CLIP_PANEL.text,
    })
  })

  it('has nothing to offer for gibberish', () => {
    expect(alternativeFor('blorp')).toBeUndefined()
  })
})

describe('dockHeights', () => {
  it('caps the dock so the preview stays in view', () => {
    expect(dockHeights([0.5, 0.9], 1000)).toEqual([500, DOCK_MAX * 1000])
  })

  it('never grows past the content in fit mode, and drops duplicate stops', () => {
    expect(dockHeights([0.5, 0.9], 1000, 300)).toEqual([300])
  })
})

describe('dockRoom', () => {
  const safe = { top: 62, bottom: 34 }

  it('leaves the picture at least 45 % of the width above a docked panel', () => {
    for (const [vw, vh, area] of [
      [440, 956, safe],
      [440, 760, { top: 0, bottom: 34 }],
      [412, 839, { top: 0, bottom: 0 }],
    ] as const) {
      const { rest, tall } = dockRoom(vw, vh, 52, area)
      const bars = Math.max(0, area.top - 6) + Math.max(0, area.bottom - 10)
      const picture = vh - bars - 44 - 44 - 12 - 52 - rest
      expect((picture * 9) / 16 / vw).toBeGreaterThanOrEqual(0.45)
      expect(tall).toBeGreaterThan(rest)
    }
  })

  it('takes the whole height next to the picture on a phone on its side', () => {
    expect(dockRoom(956, 440, 52, { top: 0, bottom: 21 }).beside).toBe(440 - 11 - 44 - 52)
  })
})
