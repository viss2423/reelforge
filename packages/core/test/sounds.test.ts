import { describe, expect, it } from 'vitest'
import {
  addTrack,
  compileRender,
  createProject,
  ExportSettings,
  insertAudioClip,
  insertMediaClip,
  insertTextClip,
  isSoundKit,
  keepToPicture,
  mainTrack,
  mainTrackLayout,
  meetGoal,
  Project,
  reelLength,
  scoreReel,
  SOUND_KIT,
  SOUND_KIT_DURATION,
  SOUND_KIT_ID,
  SOUND_KIT_RATE,
  soundKitWav,
  validateProject,
  type Asset,
  type AudioClip,
  type MediaClip,
  type SoundName,
} from '../src/index.ts'
import { followPicture } from '../src/ops/texts.ts'
import { lay, layerOf, RUNS } from '../src/reel/layers.ts'
import { asset } from './helpers.ts'

const SEC = 1_000_000
const origin = { by: 'autoedit', run: 'r' } as const
const kit = asset({
  id: SOUND_KIT_ID,
  kind: 'audio',
  hasAudio: true,
  hasVideo: false,
  duration: SOUND_KIT_DURATION,
})
const photos = Array.from({ length: 6 }, (_, i) =>
  asset({ id: `p${i}`, kind: 'image', width: 1080, height: 1920, hasAudio: false }),
)
const assets: Record<string, Asset> = Object.fromEntries([kit, ...photos].map((a) => [a.id, a]))

const reel = (form: string | undefined, each = SEC) => {
  const p = createProject({ name: 'r' })
  for (const a of photos) insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: each })
  if (form)
    for (const e of mainTrackLayout(p).slice(0, -1))
      lay(p, [layerOf(e.clip as MediaClip, form, origin, e.start, e.end - e.start)])
  return p
}
const sounds = (p: Project): AudioClip[] =>
  p.tracks.flatMap((t) =>
    t.clips.filter((c): c is AudioClip => c.type === 'audio' && c.role === 'sfx'),
  )
const nameOf = (c: AudioClip): SoundName =>
  (Object.keys(SOUND_KIT) as SoundName[]).find(
    (n) => c.in >= SOUND_KIT[n].in && c.in < SOUND_KIT[n].in + SOUND_KIT[n].duration,
  )!
/** When its hit is heard. */
const heard = (c: AudioClip): number => {
  const s = SOUND_KIT[nameOf(c)]
  return c.start + s.in + s.hit - c.in
}

describe('The sound kit', () => {
  it('is a WAV with every sound where the table says, silent in between, and always the same', () => {
    const wav = soundKitWav()
    const v = new DataView(wav.buffer)
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF')
    expect(v.getUint32(24, true)).toBe(SOUND_KIT_RATE)
    const level = (from: number, to: number): number => {
      let peak = 0
      for (let i = Math.ceil(from * 0.048); i < Math.floor(to * 0.048); i++)
        peak = Math.max(peak, Math.abs(v.getInt16(44 + i * 2, true)) / 32768)
      return peak
    }
    for (const [name, s] of Object.entries(SOUND_KIT)) {
      expect(level(s.in, s.in + s.duration)).toBeCloseTo(0.7, 1)
      expect(level(s.in + s.duration + 1000, s.in + s.duration + 99_000)).toBe(0)
      // Struck, or at its crest, where it is put to the picture. Noise that swells is loudest
      // here and there by chance: over 50 ms, as the ear does, it has one crest.
      const swells = ['slide', 'slideBack', 'whoosh', 'rise'].includes(name)
      const over = swells ? 50 : 10
      const loud = Array.from({ length: s.duration / 1000 }, (_, ms) => {
        const from = Math.round(((s.in / 1000 + ms - over / 2) * SOUND_KIT_RATE) / 1000)
        let sum = 0
        for (let i = from; i < from + over * 48; i++) sum += v.getInt16(44 + i * 2, true) ** 2
        return sum
      })
      const full = Math.max(...loud) * (swells ? 1 : 0.95 ** 2)
      const hit = loud.findIndex((x) => x >= full)
      expect(Math.abs(hit - s.hit / 1000)).toBeLessThanOrEqual(12)
    }
    expect((wav.length - 44) / 2 / SOUND_KIT_RATE).toBeCloseTo(SOUND_KIT_DURATION / SEC, 3)
    expect(soundKitWav()).toEqual(wav)
    expect(isSoundKit(kit)).toBe(true)
    expect(isSoundKit(photos[0]!)).toBe(false)
  })
})

describe('Sound for the pictures', () => {
  it.each([
    [RUNS.band, ['slide', 'slideBack']],
    [RUNS.print, ['paper', 'paperLow']],
    [RUNS.wall, ['shutter', 'shutter']],
  ] as const)('gives each %s its sound as it arrives', (form, names) => {
    const p = reel(form)
    scoreReel(p, assets, { origin })
    const small = sounds(p).filter((c) => !['land', 'rise'].includes(nameOf(c)))
    expect(small.map(nameOf)).toEqual([names[0], names[1], names[0], names[1]])
    const cuts = mainTrackLayout(p).slice(1, -1)
    small.forEach((c, i) => {
      expect(Math.abs(heard(c) - cuts[i]!.start)).toBeLessThanOrEqual(1)
    })
    expect(validateProject(p, assets)).toEqual([])
    expect(() => Project.parse(p)).not.toThrow()
  })

  it('leaves plain cuts to the song and lets the last picture land', () => {
    const p = reel(undefined)
    scoreReel(p, assets, { origin })
    expect(sounds(p).map(nameOf)).toEqual(['land'])
    expect(heard(sounds(p)[0]!)).toBe(mainTrackLayout(p).at(-1)!.start)
    const calm = reel(undefined, 2 * SEC)
    const lively = reel(undefined, 2 * SEC)
    scoreReel(calm, assets, { origin, calm: true })
    scoreReel(lively, assets, { origin })
    expect(sounds(calm).map(nameOf)).toEqual(['land'])
    expect(sounds(lively).map(nameOf)).toEqual(['rise', 'land'])
    expect(sounds(calm)[0]!.audio.volume).toBeLessThan(sounds(lively)[1]!.audio.volume)
  })

  it('follows a whip', () => {
    const p = reel(undefined)
    const e = mainTrackLayout(p)[2]!
    ;(e.clip as MediaClip).transitionIn = { type: 'whip', duration: 260_000 }
    scoreReel(p, assets, { origin, calm: true })
    expect(sounds(p).map(nameOf)).toEqual(['whoosh', 'land'])
  })

  it('lets a whip be heard to its end before the last picture builds up', () => {
    const p = reel(undefined, 1_700_000)
    const e = mainTrackLayout(p).at(-2)!
    // The build-up is due just as the whip is loudest.
    e.clip.duration = 1_200_000
    ;(e.clip as MediaClip).transitionIn = { type: 'whip', duration: 260_000 }
    scoreReel(p, assets, { origin })
    const [whip, rise, land] = sounds(p)
    expect([whip, rise, land].map((c) => nameOf(c!))).toEqual(['whoosh', 'rise', 'land'])
    expect(whip!.duration).toBe(SOUND_KIT.whoosh.duration)
    expect(rise!.start).toBe(whip!.start + whip!.duration)
    expect(rise!.start + rise!.duration).toBe(land!.start)
  })

  it('never rattles, overlaps or outlasts the reel, however quick the cuts', () => {
    for (const each of [120_000, 250_000, 400_000, 1_500_000]) {
      const p = reel(RUNS.print, each)
      const long = reelLength(p)
      scoreReel(p, assets, { origin })
      const all = sounds(p)
      all.forEach((c, i) => {
        expect(c.start + c.duration).toBeLessThanOrEqual(all[i + 1]?.start ?? long)
      })
      const taps = all.filter((c) => nameOf(c) !== 'rise').map(heard)
      taps.slice(1).forEach((t, i) => expect(t - taps[i]!).toBeGreaterThanOrEqual(259_000))
      // Each on a cut, whatever the pace.
      const cuts = mainTrackLayout(p).map((e) => e.start)
      for (const t of taps) expect(Math.min(...cuts.map((x) => Math.abs(x - t)))).toBeLessThan(2)
      expect(reelLength(p)).toBe(long)
      expect(validateProject(p, assets)).toEqual([])
    }
  })

  it('replaces its own sounds alone, and keeps them off when their track was muted', () => {
    const p = reel(RUNS.band)
    const mine = insertAudioClip(p, {
      asset: { ...kit, id: 'mine', duration: SEC },
      at: 0,
      role: 'sfx',
    })
    scoreReel(p, assets, { origin })
    const n = sounds(p).length
    scoreReel(p, assets, { origin })
    expect(sounds(p)).toHaveLength(n)
    p.tracks.find((t) =>
      t.clips.some((c) => c.type === 'audio' && c.assetId === SOUND_KIT_ID),
    )!.muted = true
    scoreReel(p, assets, { origin })
    expect(
      p.tracks.find((t) => t.clips.some((c) => c.type === 'audio' && c.assetId === SOUND_KIT_ID))!
        .muted,
    ).toBe(true)
    scoreReel(p, assets, undefined)
    expect(sounds(p).map((c) => c.id)).toEqual([mine.id])
  })

  it('has none without the kit', () => {
    const { [SOUND_KIT_ID]: _, ...without } = assets
    expect(scoreReel(reel(RUNS.band), without, { origin })).toBe(0)
  })

  it('stays with the pictures when the reel gets another length or a picture goes', () => {
    const p = reel(RUNS.band)
    scoreReel(p, assets, { origin })
    const late = (q: Project) => {
      const cuts = mainTrackLayout(q)
      return sounds(q)
        .filter((c) => nameOf(c).startsWith('slide'))
        .map((c) => heard(c) - cuts.findLast((e) => e.start <= heard(c))!.start)
    }
    const before = late(p)
    keepToPicture(p, assets, () => {
      meetGoal(p, { seconds: 9, atMost: false }, assets)
    })
    expect(reelLength(p)).toBe(9 * SEC)
    expect(late(p)).toEqual(before)
    // By hand: the third picture is deleted.
    const prev = structuredClone(p)
    const main = mainTrack(p)
    main.clips.splice(2, 1)
    let at = 0
    for (const c of main.clips) {
      c.start = at
      at += c.duration
    }
    followPicture(p, prev, assets)
    expect(late(p)).toHaveLength(before.length - 1)
    for (const c of sounds(p)) expect(c.start + c.duration).toBeLessThanOrEqual(reelLength(p))
  })

  it('writes nothing when no picture moved', () => {
    const p = reel(RUNS.band)
    scoreReel(p, assets, { origin })
    const next = structuredClone(p)
    insertTextClip(next, { at: 0, text: 'hello' })
    const tracks = next.tracks
    followPicture(next, p, assets)
    expect(next.tracks).toBe(tracks)
    addTrack(next, 'text')
  })

  it('gives a sound that is heard again an input of its own in the export', () => {
    const p = reel(RUNS.wall)
    scoreReel(p, assets, { origin })
    const plan = compileRender(p, {
      assets: Object.fromEntries(
        Object.values(assets).map((a) => [
          a.id,
          { ...a, path: `/m/${a.id}`, rotation: 0, hasVideo: a.kind === 'image' },
        ]),
      ),
      settings: ExportSettings.parse({ normalizeLoudness: false }),
      fontsDir: '/f',
      resolveLut: () => undefined,
      resolveSticker: () => undefined,
      resolveEffect: () => undefined,
      resolveAnimation: () => undefined,
      encoder: { video: 'libx264', args: ['-c:v', 'libx264'] },
      filterGraphPath: '/g',
      output: '/o.mp4',
    } as never)
    const used = [...plan.filterGraph.matchAll(/\[(\d+):a\]/g)].map((m) => m[1])
    expect(used).toHaveLength(sounds(p).length)
    expect(new Set(used).size).toBe(used.length)
  })
})
