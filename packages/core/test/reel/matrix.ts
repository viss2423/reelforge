/**
 * Automatic edits of every length, number and kind of pictures, made the way the app makes them.
 * `scripts/reel-matrix.mts` prints them as a table; `matrix.test.ts` holds a part of them to
 * what every reel must have.
 */
import type * as Core from '../../src/index.ts'
import type { Asset, Project, Us } from '../../src/index.ts'

const SEC = 1_000_000
export const LENGTHS = [5, 7, 10, 15, 30, 60] as const
export const COUNTS = [1, 2, 3, 5, 8, 15, 21, 40] as const
export const KINDS = ['landscape', 'portrait', 'mixed', 'both', 'videos', 'unread'] as const
export type Kind = (typeof KINDS)[number]

export interface Song {
  name: string
  bpm: number
}
export const SONGS: readonly Song[] = [
  { name: 'slow', bpm: 72 },
  { name: 'mid', bpm: 104 },
  { name: 'fast', bpm: 142 },
]

export interface Cell {
  seconds: number
  items: number
  kind: Kind
  song: Song
  seed: number
  style?: string
  /** This idea and not the best one. */
  idea?: string
  /** What the takes before were told with; the app does not begin with those again. */
  recent?: Core.ConceptId[]
}

/** One picture of the pool; `file` only where the reels are drawn. */
export interface Source {
  asset: Asset
  file?: string
  /** Where its subject is at some times, as the app finds it before an edit (videos). */
  seen?: NonNullable<Core.AutoEditPlan['creative']>['sightings']
}

/** Pictures without files, as different from each other as those of a real day. */
export function madeUp(core: typeof Core, n = 60): Source[] {
  const rng = core.seededRng(7)
  const lights = ['day', 'golden', 'night', 'indoor', 'overcast'] as const
  const sizes = ['wide', 'medium', 'close', 'detail'] as const
  const shapes = [
    [4032, 3024],
    [3024, 4032],
    [4032, 3024],
    [1080, 1920],
    [6000, 4000],
    [4000, 6000],
    [4032, 3024],
    [3000, 3000],
    [4032, 2268],
  ] as const
  return Array.from({ length: n }, (_, i) => {
    const video = i >= n - 12
    const [width, height] = video ? (i % 3 ? [1920, 1080] : [1080, 1920]) : shapes[i % 9]!
    const w = 0.2 + rng.next() * 0.4
    const h = 0.25 + rng.next() * 0.45
    const subject = { x: rng.next() * (1 - w), y: rng.next() * (1 - h), w, h }
    const read = {
      v: core.READ_VERSION,
      seen: true,
      palette: [
        { hex: `#${(0x203040 + Math.floor(rng.next() * 0xa0a0a0)).toString(16)}`, share: 0.6 },
        { hex: '#2b2b30', share: 0.3 },
      ],
      warmth: rng.next() - 0.5,
      contrast: 0.3 + rng.next() * 0.5,
      brightness: 0.25 + rng.next() * 0.5,
      colour: 0.3 + rng.next() * 0.5,
      light: lights[Math.floor(rng.next() * 5)]!,
      shot: sizes[Math.floor(rng.next() * 4)]!,
      motion: rng.next(),
      moods: { joyful: 0.4 },
      subjects: ['person'],
      occasions: {},
      stages: {},
      quality: 0.4 + rng.next() * 0.5,
      subject,
    }
    const asset = core.Asset.parse({
      id: `m${i}`,
      kind: video ? 'video' : 'image',
      name: `${i}`,
      size: 1,
      mime: video ? 'video/mp4' : 'image/jpeg',
      createdAt: '2026-01-01T00:00:00Z',
      hasAudio: false,
      hasVideo: video,
      fingerprint: `f${i}`,
      width,
      height,
      ...(video ? { duration: 16 * SEC, fps: 30 } : {}),
      subject: {
        ...subject,
        fx: subject.x + w / 2,
        fy: subject.y + h / 3,
        source: 'saliency',
        faces: 0,
        confidence: 0.8,
        labels: ['person'],
      },
      read,
      ...(video
        ? {
            film: {
              v: core.FILM_VERSION,
              bad: [],
              parts: [0, 5, 10].map((s, k) => ({
                start: s * SEC,
                end: (s + 5) * SEC,
                take: 0,
                score: 0.5 + 0.1 * k,
                read,
              })),
            },
          }
        : {}),
    })
    return { asset }
  })
}

/** The pictures of a cell. Where the pool has too few, some come again under another name. */
export function pictures(pool: readonly Source[], cell: Cell): Source[] {
  const wide = (s: Source): boolean => s.asset.width! > s.asset.height! * 1.05
  const photos = pool.filter((s) => s.asset.kind === 'image')
  const videos = pool.filter((s) => s.asset.kind === 'video')
  const of: Readonly<Record<Kind, readonly Source[]>> = {
    landscape: photos.filter(wide),
    portrait: photos.filter((s) => !wide(s)),
    mixed: photos,
    unread: photos,
    videos,
    both: photos.flatMap((s, i) =>
      i % 3 === 1 ? [s, videos[((i - 1) / 3) % videos.length]!] : [s],
    ),
  }
  const from = of[cell.kind]
  // The same for every seed: two takes are of the same pictures.
  const first = (cell.items * 7) % from.length
  return Array.from({ length: cell.items }, (_, i) => {
    const s = from[(first + i) % from.length]!
    const again = Math.floor(i / from.length)
    const asset = structuredClone(s.asset)
    if (again || cell.kind === 'both') asset.id = `${asset.id}x${i}`
    if (cell.kind === 'unread') delete asset.read
    return { ...s, asset }
  })
}

export interface Made {
  project: Project
  assets: Record<string, Asset>
  idea: string
  files: Record<string, string>
  beats: Us[]
}

/** The reel the app would make of a cell. */
export function makeReel(
  core: typeof Core,
  pool: readonly Source[],
  cell: Cell,
  extra: Readonly<Record<string, Asset>> = {},
): Made {
  const list = pictures(pool, cell)
  const assets: Record<string, Asset> = Object.fromEntries(list.map((s) => [s.asset.id, s.asset]))
  const target = cell.seconds * SEC
  const beat = (60 * SEC) / cell.song.bpm
  const beats = Array.from({ length: 200 }, (_, i) => Math.round(i * beat))
  const energy = beats.map((_, i) => (i % 32 < 12 ? 0.35 : i % 32 < 16 ? 0.55 : 0.9))
  // A recording is shown in as many parts as the reel has room for, its best ones.
  const room = Math.max(1, Math.round(target / (2.4 * SEC) / list.length))
  const moments = list.flatMap(({ asset, seen }) => {
    if (asset.kind === 'image') return [{ assetId: asset.id, start: 0, end: 2 * SEC }]
    const parts = asset.film?.parts ?? [{ start: 0, end: asset.duration!, score: 0.5 }]
    return parts
      .toSorted((a, b) => b.score - a.score)
      .slice(0, room)
      .toSorted((a, b) => a.start - b.start)
      .map((x) => {
        const focus = seen?.find((s) => s.at >= x.start && s.at < x.end)?.focus
        return {
          assetId: asset.id,
          start: x.start,
          end: x.end,
          score: x.score,
          ...(focus ? { focus } : {}),
        }
      })
  })
  const style = (cell.style ?? 'natural') as 'natural'
  const parts = core.reelOfParts(moments, assets)
  const concepts = parts
    ? core.makeConcepts(parts.reel, {
        target,
        style,
        seed: cell.seed,
        ...(cell.recent ? { recent: cell.recent } : {}),
      })
    : []
  const concept = (cell.idea && concepts.find((c) => c.id === cell.idea)) || concepts[0]
  const title =
    parts && concept
      ? core.titleOf(
          parts.reel,
          concept.shots.map((s) => s.assetId),
          concept.id === 'chapters' ? 'order' : 'whole',
        )
      : undefined
  const sightings = list.flatMap((s) => s.seen ?? [])
  const plan: Core.AutoEditPlan = {
    moments,
    music: { beats, downbeats: beats.filter((_, i) => i % 4 === 0) },
    ...(title ? { hookText: { text: title, onOpening: true } } : {}),
    creative: {
      style,
      seed: cell.seed,
      target,
      energy,
      ending: false,
      ...(sightings.length ? { sightings } : {}),
    },
  }
  const told =
    parts && concept
      ? core.applyConcept({ ...plan, moments: parts.moments }, concept, parts.reel, parts.assets)
      : undefined
  const project = core.createProject({ name: 'matrix' })
  const all = { ...extra, ...assets }
  core.assembleAutoEdit(
    project,
    told
      ? {
          ...told,
          moments: told.moments.map((m) => ({ ...m, assetId: parts!.assetOf(m.assetId) })),
        }
      : plan,
    all,
  )
  core.meetGoal(project, { seconds: cell.seconds, atMost: false }, all)
  return {
    project,
    assets: all,
    idea: told ? concept!.id : 'none',
    files: Object.fromEntries(list.flatMap((s) => (s.file ? [[s.asset.id, s.file]] : []))),
    beats,
  }
}
