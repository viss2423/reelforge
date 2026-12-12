/**
 * Music options and musical structure: section picking (hook / chorus / drop), beat / bar /
 * phrase grids, re-timing cuts to a new song, and replace-not-stack for every music op.
 */
import { describe, expect, it } from 'vitest'
import {
  MUSIC_FADE_IN_ON_BEAT,
  OpError,
  applyMusicSetting,
  addTrack,
  barGrid,
  insertAudioClip,
  insertMusicClip,
  mainTrackLayout,
  musicBed,
  musicClips,
  musicEndFade,
  musicGrids,
  pickMusicSection,
  retimeToBeats,
  sec,
  setMusicMix,
  startMusicFrom,
  swapMusic,
  syncToBeats,
  validateProject,
  type Asset,
  type MusicMeta,
  type Project,
  type Us,
} from '../src/index.ts'
import { asset, projectWithMain } from './helpers.ts'

const meta = (over: Partial<MusicMeta> = {}): MusicMeta => ({
  source: 'openverse',
  trackId: 'openverse:1',
  title: 'Song',
  artist: 'Band',
  licence: { code: 'cc0', name: 'CC0', attributionRequired: false },
  ...over,
})

/** A song with a steady grid at `bpm` (beats from 0), bars every 4 beats. */
const song = (bpm: number, seconds = 120, over: Partial<MusicMeta> = {}): Asset => {
  const step = Math.round(60_000_000 / bpm)
  const beats = Array.from({ length: Math.floor((seconds * 1e6) / step) }, (_, i) => i * step)
  return asset({
    kind: 'audio',
    hasVideo: false,
    duration: sec(seconds),
    beats,
    music: meta({ bpm, downbeats: beats.filter((_, i) => i % 4 === 0), ...over }),
  })
}

/** Cut times (playback µs) of the main track. */
const cuts = (p: Project): Us[] => mainTrackLayout(p).map((e) => e.end)

/** Distance from each cut to the nearest grid point. */
const offGrid = (times: readonly Us[], grid: readonly Us[]): number[] =>
  times.map((t) => Math.min(...grid.map((g) => Math.abs(g - t))))

/**
 * Per-beat energy of a typical song: quiet intro (0–16 s), verse (16–32 s), chorus with a jump
 * (32–48 s), verse, chorus again (64–80 s), outro.
 */
const songEnergy = (beats: readonly Us[]): number[] =>
  beats.map((b) => {
    const s = b / 1e6
    if (s < 16) return 0.15
    if (s < 32) return 0.45
    if (s < 48) return 0.95
    if (s < 64) return 0.45
    if (s < 80) return 0.9
    return 0.2
  })

describe('musicGrids / barGrid', () => {
  it('derives bars from steady downbeats and phrases from the energy rises', () => {
    const a = song(120, 96)
    const energy = songEnergy(a.beats!)
    const g = musicGrids(a.beats!, a.music!.downbeats!, { energy })
    expect(g.bpm).toBeCloseTo(120, 1)
    expect(g.beat).toBe(500_000)
    expect(g.bars[1]).toBe(sec(2))
    // 4-bar phrases (8 s at 120 BPM) start where the sections change: 16 s, 32 s, 48 s…
    expect(g.phrases).toContain(sec(16))
    expect(g.phrases).toContain(sec(32))
    expect(g.phrases).not.toContain(sec(2))
  })

  it('falls back to every 4th beat when the downbeats are erratic', () => {
    const beats = Array.from({ length: 32 }, (_, i) => i * 500_000)
    const erratic = [0, 700_000, 2_900_000, 3_100_000, 9_000_000]
    expect(barGrid(beats, erratic)).toEqual(beats.filter((_, i) => i % 4 === 0))
  })
})

describe('pickMusicSection', () => {
  const a = song(120, 96)
  const beats = a.beats!
  const downbeats = a.music!.downbeats!
  const energy = songEnergy(beats)

  it('starts a 15 s reel on the first chorus (a phrase start), not the intro', () => {
    const s = pickMusicSection({ beats, downbeats, energy, length: sec(15), duration: sec(96) })
    expect(s.start).toBe(sec(32))
    expect(s.on).toBe('phrase')
    expect(s.end).toBe(sec(47))
  })

  it('a 30 s reel still enters on a chorus', () => {
    const s = pickMusicSection({ beats, downbeats, energy, length: sec(30), duration: sec(96) })
    expect([sec(32), sec(64)]).toContain(s.start)
    expect(downbeats).toContain(s.start)
  })

  it('never starts where the song would run out, and uses 0 for short songs', () => {
    const s = pickMusicSection({ beats, downbeats, energy, length: sec(60), duration: sec(96) })
    expect(s.start + sec(60)).toBeLessThanOrEqual(sec(96))
    const short = pickMusicSection({ beats, downbeats, energy, length: sec(200) })
    expect(short).toMatchObject({ start: 0, on: 'start' })
  })

  it('starts on a bar even when the energy rise is a little off the grid', () => {
    // The chorus "arrives" 0.3 s late (pickup): the start still snaps to the bar line.
    const late = beats.map((b) => {
      const s = b / 1e6
      return s >= 32.3 && s < 48 ? 0.95 : energy[beats.indexOf(b)]!
    })
    const s = pickMusicSection({ beats, downbeats, energy: late, length: sec(10) })
    expect(downbeats).toContain(s.start)
  })
})

describe('musicEndFade', () => {
  it('starts the fade-out on the last bar line 0.6–2.5 s before the end', () => {
    const bars = [0, sec(2), sec(4), sec(6), sec(8)]
    expect(musicEndFade(bars, sec(9))).toBe(sec(1))
    expect(musicEndFade(bars, sec(8.3))).toBe(sec(2.3))
    // No bar in range → three beats, clamped.
    expect(musicEndFade([], sec(9), 400_000)).toBe(1_200_000)
    expect(musicEndFade([], sec(9), 100_000)).toBe(600_000)
  })
})

describe('insertMusicClip: entering on the drop', () => {
  it('uses a de-click fade (not a soft fade) when it enters on a beat, and a bar-line fade-out', () => {
    const { p, assets } = projectWithMain([sec(9)])
    const a = song(120, 120, { section: { start: sec(32), end: sec(47) } })
    assets[a.id] = a
    const clip = insertMusicClip(p, { asset: a })
    expect(clip.in).toBe(sec(32))
    expect(clip.audio.fadeIn).toBe(MUSIC_FADE_IN_ON_BEAT)
    // Bars at 0, 2, 4, 6, 8 s on the timeline; the reel ends at 9 s → fade from 8 s.
    expect(clip.audio.fadeOut).toBe(sec(1))
  })
})

describe('replace, never stack', () => {
  it('insertMusicClip twice leaves exactly one bed', () => {
    const { p, assets } = projectWithMain([sec(8), sec(8)])
    const a = song(120)
    const b = song(100)
    assets[a.id] = a
    assets[b.id] = b
    insertMusicClip(p, { asset: a })
    insertMusicClip(p, { asset: b })
    insertMusicClip(p, { asset: a })
    expect(musicClips(p)).toHaveLength(1)
    expect(musicBed(p)!.assetId).toBe(a.id)
    expect(validateProject(p, assets)).toEqual([])
  })

  it('swapMusic replaces the bed (also beds on other audio tracks) and keeps voice-overs', () => {
    const { p, assets } = projectWithMain([sec(6), sec(6)])
    const old = song(120)
    const vo = asset({ kind: 'audio', hasVideo: false, duration: sec(4) })
    assets[old.id] = old
    assets[vo.id] = vo
    insertMusicClip(p, { asset: old })
    const second = addTrack(p, 'audio')
    insertAudioClip(p, { asset: old, at: sec(2), role: 'music', trackId: second.id })
    insertAudioClip(p, { asset: vo, at: 0, role: 'voiceover' })
    const next = song(100)
    assets[next.id] = next
    swapMusic(p, { asset: next, assets })
    expect(musicClips(p).map((c) => c.assetId)).toEqual([next.id])
    const roles = p.tracks.flatMap((t) =>
      t.clips.flatMap((c) => (c.type === 'audio' ? [c.role] : [])),
    )
    expect(roles.toSorted()).toEqual(['music', 'voiceover'])
    expect(validateProject(p, assets)).toEqual([])
  })

  it('refuses instead of stacking when the old bed is on a locked track', () => {
    const { p, assets } = projectWithMain([sec(6)])
    const a = song(120)
    assets[a.id] = a
    insertMusicClip(p, { asset: a })
    const t = p.tracks.find((x) => x.clips.some((c) => c.type === 'audio'))!
    t.locked = true
    const b = song(90)
    expect(() => insertMusicClip(p, { asset: b })).toThrow(OpError)
    expect(() => swapMusic(p, { asset: b, assets })).toThrow(OpError)
    expect(musicClips(p)).toHaveLength(1)
  })
})

describe('retimeToBeats / swapMusic keep the edit on the new song', () => {
  it('moves every cut onto the new grid and keeps the reel length (no shrinking)', () => {
    const { p, assets } = projectWithMain([sec(3.2), sec(2.9), sec(4.1), sec(3.4)])
    const grid120 = Array.from({ length: 40 }, (_, i) => i * 500_000)
    syncToBeats(p, grid120)
    const before = cuts(p).at(-1)!
    // A 93 BPM song: none of the 120 BPM cuts are on it.
    const step = Math.round(60_000_000 / 93)
    const grid93 = Array.from({ length: 30 }, (_, i) => i * step)
    const landed = retimeToBeats(p, grid93, { assets })
    expect(landed).toBe(4)
    expect(Math.max(...offGrid(cuts(p), grid93))).toBeLessThanOrEqual(50)
    expect(Math.abs(cuts(p).at(-1)! - before)).toBeLessThanOrEqual(step)
    expect(validateProject(p, assets)).toEqual([])
  })

  it('swapping back and forth does not shrink the reel', () => {
    const { p, assets } = projectWithMain([sec(3), sec(3), sec(3), sec(3)])
    const a = song(120)
    const b = song(97)
    assets[a.id] = a
    assets[b.id] = b
    insertMusicClip(p, { asset: a, sourceStart: 0 })
    const start = cuts(p).at(-1)!
    for (let i = 0; i < 6; i++) swapMusic(p, { asset: i % 2 ? a : b, sourceStart: 0, assets })
    expect(cuts(p).at(-1)!).toBeGreaterThan(start - sec(1.5))
    expect(musicClips(p)).toHaveLength(1)
  })

  it('clears the old beat grid when the new song has no beat analysis', () => {
    const { p, assets } = projectWithMain([sec(3), sec(3)])
    const previous = song(120)
    const next = song(97)
    delete next.beats
    assets[previous.id] = previous
    assets[next.id] = next
    insertMusicClip(p, { asset: previous })
    p.markers.push({ id: 'manual', kind: 'user', t: sec(1) })
    expect(p.markers.some((m) => m.kind === 'beat')).toBe(true)

    swapMusic(p, { asset: next, assets })

    expect(p.markers.map((m) => m.id)).toEqual(['manual'])
  })

  it('swapMusic keeps volume and ducking and puts cuts on the new beats (timeline)', () => {
    const { p, assets } = projectWithMain([sec(2.7), sec(3.3), sec(2.2)])
    const a = song(120)
    assets[a.id] = a
    insertMusicClip(p, { asset: a, duck: true, volume: 0.5 })
    const b = song(105, 120, { section: { start: sec(20), end: sec(40) } })
    assets[b.id] = b
    const { clip, cuts: n } = swapMusic(p, { asset: b, assets })
    expect(clip).toMatchObject({ duckUnderVoice: true, assetId: b.id })
    expect(clip.audio.volume).toBe(0.5)
    expect(n).toBe(3)
    // The new song's beats on the timeline (it enters at 20 s of the song).
    const tl = b.beats!.map((x) => x - clip.in).filter((t) => t >= 0)
    expect(Math.max(...offGrid(cuts(p), tl))).toBeLessThanOrEqual(50)
    // The beat markers are the new song's.
    const markers = p.markers.filter((m) => m.kind === 'beat').map((m) => m.t)
    expect(markers.slice(0, 4)).toEqual(tl.slice(0, 4))
  })

  it('falls back to an earlier beat when the footage has no room to extend', () => {
    const { p, clips, assets } = projectWithMain([sec(3), sec(3)])
    // The first clip already plays its whole source.
    assets[clips[0]!.assetId] = { ...assets[clips[0]!.assetId]!, duration: sec(3) }
    const grid = [0, sec(2.8), sec(3.3), sec(6.1)]
    retimeToBeats(p, grid, { assets, maxShift: sec(1) })
    expect(cuts(p)[0]).toBe(sec(2.8))
  })
})

describe('music options', () => {
  it('setMusicMix sets music volume, original sound and ducking with change lines', () => {
    const { p, assets } = projectWithMain([sec(5), sec(5)])
    const a = song(120)
    assets[a.id] = a
    insertMusicClip(p, { asset: a })
    expect(setMusicMix(p, { volume: 0.4, original: 0, duck: true })).toEqual([
      'Music 40 %',
      'Music lowers when someone talks',
      'Original sound off',
    ])
    expect(musicBed(p)!.audio.volume).toBe(0.4)
    expect(musicBed(p)!.duckUnderVoice).toBe(true)
    for (const e of mainTrackLayout(p))
      expect(e.clip.type === 'video' && e.clip.audio.muted).toBe(true)
    expect(setMusicMix(p, { volume: 0.4 })).toEqual([])
    expect(setMusicMix(p, { original: 1 })).toEqual(['Original sound 100 %'])
    expect(validateProject(p, assets)).toEqual([])
  })

  it('setMusicMix without music only allows the original-sound balance', () => {
    const { p } = projectWithMain([sec(5)])
    expect(() => setMusicMix(p, { volume: 0.5 })).toThrow(OpError)
    expect(setMusicMix(p, { original: 0.5 })).toEqual(['Original sound 50 %'])
  })

  it('startMusicFrom moves the bed to the drop or the beginning, markers follow', () => {
    const { p, assets } = projectWithMain([sec(10)])
    const a = song(120, 120, { section: { start: sec(32), end: sec(42) } })
    assets[a.id] = a
    insertMusicClip(p, { asset: a, sourceStart: 0 })
    expect(musicBed(p)!.in).toBe(0)
    expect(startMusicFrom(p, assets, { from: 'drop' })).toBe(sec(32))
    expect(musicBed(p)!.audio.fadeIn).toBe(MUSIC_FADE_IN_ON_BEAT)
    expect(musicClips(p)).toHaveLength(1)
    expect(startMusicFrom(p, assets, { from: 'start' })).toBe(0)
    expect(musicBed(p)!.audio.fadeIn).toBe(0)
    // Near the end of the song: moved earlier so the reel stays covered.
    expect(startMusicFrom(p, assets, { from: sec(115) })).toBe(sec(110))
    expect(musicBed(p)!.duration).toBe(sec(10))
    expect(p.markers.filter((m) => m.kind === 'beat')[0]!.t).toBe(0)
    expect(validateProject(p, assets)).toEqual([])
  })

  it('startMusicFrom without music is a no-op', () => {
    const { p, assets } = projectWithMain([sec(5)])
    expect(startMusicFrom(p, assets, { from: 'drop' })).toBeUndefined()
  })
})

describe('applyMusicSetting (chat music options)', () => {
  it('applies each option to the one bed and never adds a second', () => {
    const { p, assets } = projectWithMain([sec(6), sec(6)])
    const a = song(120, 120, { section: { start: sec(32), end: sec(44) } })
    assets[a.id] = a
    insertMusicClip(p, { asset: a, sourceStart: 0 })
    expect(applyMusicSetting(p, assets, 'duck')).toEqual(['Music lowers when someone talks'])
    expect(applyMusicSetting(p, assets, 'quieter')).toEqual(['Music 70 %'])
    expect(applyMusicSetting(p, assets, 'louder')).toEqual(['Music 98 %'])
    expect(applyMusicSetting(p, assets, 'drop')).toEqual(['Music enters at 32 s of the song'])
    expect(applyMusicSetting(p, assets, 'start')).toEqual(['Music plays from its start'])
    expect(applyMusicSetting(p, assets, 'originalQuieter')).toEqual(['Original sound 60 %'])
    expect(applyMusicSetting(p, assets, 'originalOff')).toEqual(['Original sound off'])
    expect(applyMusicSetting(p, assets, 'originalLouder')).toEqual(['Original sound 30 %'])
    expect(musicClips(p)).toHaveLength(1)
    expect(validateProject(p, assets)).toEqual([])
    expect(applyMusicSetting(p, assets, 'remove')).toEqual(['Music removed'])
    expect(musicClips(p)).toHaveLength(0)
    expect(p.markers.some((m) => m.kind === 'beat')).toBe(false)
    expect(() => applyMusicSetting(p, assets, 'duck')).toThrow(OpError)
  })
})
