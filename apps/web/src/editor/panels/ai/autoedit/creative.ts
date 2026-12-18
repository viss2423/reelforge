import { hashSeed, type Asset, type AutoEditPlan, type TemplatePreset } from '@reelforge/core'
import { listTemplates, LIVE_PACK } from '@/lib/packs.ts'
import type { AutoEditOptions, AutoEditVariant } from './flow.ts'

const ideas = [
  {
    id: 'story',
    name: 'Story cut',
    description: 'Follow the selected moments in order, with the original rhythm.',
  },
  {
    id: 'reveal',
    name: 'Save the reveal',
    description: 'Build up in quick cuts and hold the strongest shot for last.',
  },
  {
    id: 'contrast',
    name: 'Change perspective',
    description: 'Cut between wide views and details, then settle on the last shot.',
  },
  {
    id: 'rush',
    name: 'Cold open',
    description: 'Lead with a standout shot, pause, then accelerate.',
  },
]

export interface CreativeChoices {
  templates: { ref: string; name: string; preset: TemplatePreset }[]
  ideas: typeof ideas
  templateRef: string
  ideaId: string
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2)

export function chooseCut(
  o: AutoEditOptions,
  media: Asset[],
  seed: number,
  bpm: number,
): CreativeChoices {
  const tags = new Set(
    words([o.topic, o.vibe, ...media.flatMap((a) => a.subject?.labels ?? [])].join(' ')),
  )
  const photos = media.filter((a) => a.kind === 'image').length
  const count = Math.max(1, media.length)
  const templates = listTemplates(o.packs)
    .filter((e) => e.duration > 0)
    .map((e) => {
      const t = e.template
      const n = t.slots.length
      const kinds = t.slots.filter((s) => s.kind === 'image').length / n
      const video = t.slots.filter((s) => s.kind === 'video').length / n
      const mismatch = Math.max(0, kinds - photos / count, video - (count - photos) / count)
      const matches = new Set(words([t.name, ...t.tags].join(' ')).filter((w) => tags.has(w))).size
      const fit = Math.min(n, count) / Math.max(n, count)
      const tempo = t.musicHint?.bpm
      const score =
        (e.packId === LIVE_PACK ? 4 : 0) +
        (e.fresh ? 1 : 0) +
        matches * 4 +
        fit * 4 -
        mismatch * 8 +
        t.trendScore / 100 +
        (tempo ? Math.max(0, 2 - Math.abs(tempo - bpm) / 15) : 0) +
        (new Set(t.slots.map((s) => s.duration)).size > 1 ? 1 : 0) +
        (hashSeed(seed + '|' + e.ref) >>> 0) / 4294967296
      return { ref: e.ref, name: t.name, preset: t, score }
    })
    .toSorted((a, b) => b.score - a.score)
  const chosen =
    templates.find((t) => t.ref === o.templateRef) ??
    (o.templateRef === 'none' ? undefined : templates[0])
  // With a confident subject in a photo set, place it at the template's focal point.
  // Explicit template choices and narrative footage keep the supplied sequence.
  let ideaId = 'story'
  if (
    chosen &&
    !o.templateRef &&
    photos === count &&
    count >= 3 &&
    media.some((a) => (a.subject?.confidence ?? 0) >= 0.65)
  ) {
    const ds = chosen.preset.slots.map((s) => s.duration)
    const avg = chosen.preset.slots.reduce((sum, s) => sum + s.duration, 0) / ds.length
    if (ds.at(-1)! > 1.2 * avg) ideaId = 'reveal'
    else if (ds[0]! < avg * 0.8) ideaId = 'rush'
    else if (media.every((a) => a.subject)) ideaId = 'contrast'
  }
  return { templates, ideas, templateRef: chosen?.ref ?? 'none', ideaId }
}

export const selectedPreset = (c: CreativeChoices) =>
  c.templates.find((t) => t.ref === c.templateRef)?.preset

/** Send only structural cues to the ranker. Pack copy never becomes an instruction. */
export function rankBrief(vibe: string, t?: TemplatePreset): string {
  if (!t || t.slots.length < 2) return vibe
  const ds = t.slots.map((s) => s.duration)
  const avg = ds.reduce((sum, d) => sum + d, 0) / ds.length
  const opening = ds[0]! < avg ? 'quick hook' : 'establish scene'
  const finish = ds.at(-1)! > avg ? 'save strongest reveal for last' : 'finish on action'
  return `${vibe}, ${ds.length} shots, ${opening}, ${finish}`.slice(0, 80)
}

type Moment = AutoEditPlan['moments'][number]

/** Always work from the ranked take, so switching back restores the original order. */
export function shapeVariant(
  v: AutoEditVariant,
  c: CreativeChoices,
  assets: Record<string, Asset>,
): AutoEditVariant {
  const original = v.originalMoments ?? v.plan.moments
  if (!v.plan.creative || v.plan.captions) return v
  const creative = { ...v.plan.creative }
  const preset = selectedPreset(c)
  if (preset) creative.template = preset
  else delete creative.template
  const moments = [...original]
  const id = c.ideaId
  if (id !== 'story' && moments.length > 1) {
    const strength = (m: Moment) => m.score ?? assets[m.assetId]?.subject?.confidence ?? 0
    const area = (m: Moment) => {
      const a = assets[m.assetId]
      return a?.subject ? a.subject.w * a.subject.h : (a?.height ?? 1) / (a?.width || 1)
    }
    if (id === 'contrast') {
      const sorted = moments.toSorted((a, b) => area(a) - area(b))
      for (let i = 0; i < sorted.length; i++)
        moments[i] = sorted[i % 2 === 0 ? i / 2 : sorted.length - (i + 1) / 2]!
    } else {
      const best = moments.reduce((a, b) => (strength(b) > strength(a) ? b : a))
      moments.splice(moments.indexOf(best), 1)
      if (id === 'rush') moments.unshift(best)
      else moments.push(best)
    }
    // Retain the template accents and vary how much time the viewer gets at each end.
    const base =
      preset && preset.slots.length > 1
        ? preset.slots
        : Array.from({ length: moments.length }, () => ({ duration: 1_000_000 }))
    creative.template = {
      ...creative.template,
      slots: base.map((slot, i) => {
        const x = i / (base.length - 1)
        const weight =
          id === 'reveal'
            ? x === 1
              ? 2.4
              : 1.15 - 0.65 * x
            : id === 'rush'
              ? i === 0
                ? 0.72
                : 1.85 - 1.4 * x
              : x === 1
                ? 1.35
                : i % 2
                  ? 0.65
                  : 1.25
        return { ...slot, duration: Math.max(1, Math.round(slot.duration * weight)) }
      }),
    }
  }
  return { ...v, originalMoments: original, plan: { ...v.plan, moments, creative } }
}
