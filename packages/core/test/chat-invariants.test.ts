/**
 * Property test: any sequence of the edits a chat turn can make (texts added, moved and
 * removed, a hook, clips removed / trimmed / sped up / moved, a whole-reel speed, silences
 * cut, cuts on the beat, a new music bed, looks, captions…) keeps the reel sound. After
 * every turn: the project validates, no two texts are on screen at once, no text, sticker
 * or overlay runs past the last shot, the music bed never plays past the picture, and the
 * main track has one clip per position.
 *
 * Each turn runs like the editor runs it: on an Immer draft, inside `keepToPicture`, and a
 * refusal (OpError) leaves the reel as it was.
 */
import * as fc from 'fast-check'
import { produce } from 'immer'
import { describe, expect, it } from 'vitest'
import {
  LOOK_IDS,
  OpError,
  adjustBrightness,
  applyLook,
  buildCaptions,
  cutReelEdge,
  deleteTexts,
  insertMediaClip,
  insertMusicClip,
  insertStickerClip,
  keepToPicture,
  mainTrack,
  mainTrackLayout,
  moveShot,
  moveTextInTime,
  musicLevel,
  muteShot,
  placeHookText,
  placeTexts,
  putText,
  reelLength,
  removeMainClip,
  removeSourceRanges,
  retimeShots,
  scaleTexts,
  setClipSpeed,
  shotSpeed,
  syncToBeats,
  textClips,
  textOverlaps,
  trimShot,
  validateProject,
  type Asset,
  type Project,
} from '../src/index.ts'
import { asset, captionStyle, project, words } from './helpers.ts'

const SEC = 1_000_000
const RUNS = Number(process.env.FC_RUNS ?? 150)

interface World {
  p: Project
  assets: Record<string, Asset>
  pool: Asset[]
}

const world = (clips: number): World => {
  const pool = [
    asset({ duration: 8 * SEC }),
    asset({ duration: 3 * SEC }),
    asset({ kind: 'image' }),
    asset({ kind: 'audio', duration: 20 * SEC }),
    asset({ kind: 'audio', duration: 4 * SEC }),
  ]
  const assets = Object.fromEntries(pool.map((a) => [a.id, a]))
  const p = project()
  for (let i = 0; i < clips; i++)
    insertMediaClip(p, {
      trackId: mainTrack(p).id,
      asset: pool[i % 3]!,
      duration: (1 + (i % 3)) * SEC,
    })
  return { p, assets, pool }
}

const mainClips = (p: Project) => mainTrack(p).clips
const pick = <T>(xs: readonly T[], k: number): T | undefined =>
  xs.length ? xs[k % xs.length] : undefined

/** One chat turn's edit (runs on a draft). */
type Turn = (d: Project, w: World) => void
const idx = fc.nat(1000)
const SPOTS = ['top', 'middle', 'bottom'] as const

const turns: fc.Arbitrary<Turn>[] = [
  // add_text at the start / the end
  fc.record({ end: fc.boolean(), n: fc.nat(9) }).map(
    ({ end, n }) =>
      (d: Project) =>
        void putText(d, { text: `Text ${n}`, at: end ? 'end' : 'start' }),
  ),
  // hook (the hook tool and "make the intro grab attention")
  fc.nat(9).map((n) => (d: Project) => {
    placeHookText(d, { at: 0, duration: 3 * SEC, text: `Hook ${n}` }).transform.y.value = 480
  }),
  // move_text in time / on screen
  fc.record({ k: idx, end: fc.boolean() }).map(({ k, end }) => (d: Project) => {
    const t = pick(textClips(d), k)
    if (t) moveTextInTime(d, t, end ? 'end' : 'start')
  }),
  fc.record({ k: idx, s: fc.nat(2) }).map(({ k, s }) => (d: Project) => {
    const t = pick(textClips(d), k)
    if (t) placeTexts([t], SPOTS[s]!)
  }),
  fc.record({ k: idx, a: fc.integer({ min: -2, max: 2 }) }).map(({ k, a }) => (d: Project) => {
    const t = pick(textClips(d), k)
    if (t) scaleTexts([t], a)
  }),
  // remove_text
  idx.map((k) => (d: Project) => {
    const t = pick(textClips(d), k)
    if (t) deleteTexts(d, [t])
  }),
  // remove_clip / clip_trim / clip_speed / clip_faster / clip_slower / clip_mute / clip_to_*
  idx.map((k) => (d: Project, w: World) => {
    const n = mainClips(d).length
    if (n) removeMainClip(d, (k % n) + 1, w.assets)
  }),
  fc
    .record({ k: idx, s: fc.option(fc.double({ min: 0.3, max: 12, noNaN: true })) })
    .map(({ k, s }) => (d: Project, w: World) => {
      const c = pick(mainClips(d), k)
      if (c) trimShot(d, c.id, s ?? undefined, w.assets)
    }),
  fc
    .record({
      k: idx,
      f: fc.constantFrom(0.25, 0.5, 0.667, 0.8, 1, 1.25, 1.5, 2, 4),
      rel: fc.boolean(),
    })
    .map(({ k, f, rel }) => (d: Project, w: World) => {
      const c = pick(mainClips(d), k)
      if (c) shotSpeed(d, c.id, f, w.assets, { relative: rel })
    }),
  idx.map((k) => (d: Project) => {
    const c = pick(mainClips(d), k)
    if (c) muteShot(d, c.id)
  }),
  fc.record({ k: idx, end: fc.boolean() }).map(({ k, end }) => (d: Project) => {
    const c = pick(mainClips(d), k)
    if (c) moveShot(d, c.id, end ? 'end' : 'start')
  }),
  // shorter / longer
  fc.constantFrom(0.75, 1.3).map((f) => (d: Project, w: World) => {
    retimeShots(d, f, w.assets, { videos: true })
  }),
  // cut_start / cut_end
  fc
    .record({ end: fc.boolean(), s: fc.double({ min: 0.1, max: 9, noNaN: true }) })
    .map(({ end, s }) => (d: Project, w: World) => {
      cutReelEdge(d, end ? 'end' : 'start', s, w.assets)
    }),
  // music_louder / music_quieter
  fc.integer({ min: -3, max: 3 }).map((a) => (d: Project) => void musicLevel(d, a)),
  // speed (the whole reel)
  fc.constantFrom(0.5, 0.8, 1.25, 2).map((f) => (d: Project) => {
    for (const c of mainClips(d))
      if (c.type === 'video') setClipSpeed(d, c.id, Math.min(4, Math.max(0.25, c.speed * f)))
  }),
  // silences / fillers
  fc
    .record({
      k: idx,
      ranges: fc.array(fc.tuple(fc.nat(8 * SEC), fc.integer({ min: 50_000, max: 2 * SEC })), {
        maxLength: 4,
      }),
    })
    .map(({ k, ranges }) => (d: Project) => {
      const c = pick(mainClips(d), k)
      if (c?.type === 'video')
        removeSourceRanges(
          d,
          c.id,
          ranges.map(([s, l]) => ({ start: s, end: s + l })),
        )
    }),
  // beats
  fc
    .array(fc.nat(12 * SEC), { minLength: 1, maxLength: 16 })
    .map((beats) => (d: Project) => syncToBeats(d, beats, { every: 1 })),
  // music
  fc
    .record({ long: fc.boolean(), at: fc.nat(15 * SEC) })
    .map(({ long, at }) => (d: Project, w: World) => {
      insertMusicClip(d, { asset: w.pool[long ? 3 : 4]!, sourceStart: at })
    }),
  // looks, brightness
  fc
    .record({ look: fc.constantFrom(...LOOK_IDS), a: fc.constantFrom(-1, 1, 2) })
    .map(({ look, a }) => (d: Project, w: World) => {
      applyLook(d, look, a, { assets: w.assets, filter: null })
    }),
  fc.constantFrom(-1, 1).map((a) => (d: Project) => void adjustBrightness(d, a)),
  // captions
  fc.constant((d: Project, w: World) => {
    buildCaptions(d, { [w.pool[0]!.id]: words(20), [w.pool[1]!.id]: words(6) }, captionStyle())
  }),
  // a new upload lands on the main track (auto-insert), a sticker by hand
  fc.record({ a: fc.nat(2), k: idx }).map(({ a, k }) => (d: Project, w: World) => {
    insertMediaClip(d, {
      trackId: mainTrack(d).id,
      asset: w.pool[a]!,
      index: k % (mainClips(d).length + 1),
      duration: SEC,
    })
  }),
  fc.nat(6 * SEC).map((at) => (d: Project) => {
    const len = reelLength(d)
    if (len > 400_000)
      insertStickerClip(d, { at: at % (len - 200_000), duration: 200_000, ref: 'p/s' })
  }),
]

/** Every way the reel can be broken by a chat turn; empty when sound. */
const problems = (p: Project, assets: Readonly<Record<string, Asset>>): string[] => {
  const out = validateProject(p, assets).map((i) => `${i.code}: ${i.message}`)
  for (const [a, b] of textOverlaps(p)) out.push(`texts “${a.text}” and “${b.text}” overlap`)
  const end = reelLength(p)
  const hasMain = mainTrackLayout(p).length > 0
  for (const t of p.tracks) {
    if (t.kind === 'main') continue
    for (const c of t.clips) {
      if (!hasMain) continue
      if (
        (c.type === 'text' || c.type === 'sticker' || t.kind === 'overlay') &&
        c.start + c.duration > end
      )
        out.push(`${c.type} ${c.id} ends at ${c.start + c.duration}, past the reel (${end})`)
      if (c.type === 'audio' && c.role === 'music' && c.start + c.duration > end)
        out.push(`music ${c.id} ends at ${c.start + c.duration}, past the picture (${end})`)
    }
  }
  const starts = mainTrackLayout(p).map((e) => e.start)
  if (new Set(starts).size !== starts.length)
    out.push(`main clips share a position: ${starts.join(', ')}`)
  return out
}

/** One turn as the editor runs it: one draft, picture-length clean-up, refusals change nothing. */
const turn = (state: Project, w: World, t: Turn): Project => {
  try {
    return produce(state, (d) => {
      keepToPicture(d as Project, w.assets, () => t(d as Project, w))
    })
  } catch (e) {
    if (!(e instanceof OpError)) throw e
    return state
  }
}

describe('chat turns keep the reel sound', () => {
  it('random turn sequences never overlap texts, run past the reel or stack clips', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.oneof(...turns), { minLength: 1, maxLength: 20 }),
        (clips, seq) => {
          const w = world(clips)
          let state = w.p
          expect(problems(state, w.assets)).toEqual([])
          for (const [i, t] of seq.entries()) {
            state = turn(state, w, t)
            expect(problems(state, w.assets), `after turn ${i + 1}`).toEqual([])
          }
        },
      ),
      { numRuns: RUNS },
    )
  })
})
