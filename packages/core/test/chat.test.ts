/** Reel chat: intent parsing / normalising and the deterministic style presets. */
import { describe, expect, it } from 'vitest'
import {
  LOOKS,
  Project,
  adjustBrightness,
  applyLook,
  buildCaptions,
  describeIntent,
  fingerprintPlan,
  FINGERPRINT_SAMPLE,
  insertMediaClip,
  keepOnly,
  letterboxBar,
  mainTrack,
  moveToFront,
  nameMatches,
  normalizeIntents,
  parseChatRequest,
  projectDuration,
  removeMainClip,
  resolveFollowUp,
  retimeShots,
  scaleCaptions,
  stepLetterbox,
  validateProject,
  insertMusicClip,
  intentToRaw,
  type MediaClip,
} from '../src/index.ts'
import { asset, captionStyle, project, projectWithMain, words } from './helpers.ts'

const SEC = 1_000_000
const main = (p: Project): MediaClip[] => mainTrack(p).clips as MediaClip[]
const valid = (p: Project) => expect(validateProject(p)).toEqual([])

describe('parseChatRequest', () => {
  it.each([
    ['make it more cinematic', [{ kind: 'look', look: 'cinematic', amount: 1 }]],
    ['Make it MUCH more cinematic', [{ kind: 'look', look: 'cinematic', amount: 2 }]],
    ['less cinematic please', [{ kind: 'look', look: 'cinematic', amount: -1 }]],
    ['this is too cinematic', [{ kind: 'look', look: 'cinematic', amount: -1 }]],
    ['more energetic', [{ kind: 'look', look: 'energetic', amount: 1 }]],
    ['faster', [{ kind: 'look', look: 'energetic', amount: 1 }]],
    ['make it calmer', [{ kind: 'look', look: 'calm', amount: 1 }]],
    ['give it a vintage look', [{ kind: 'look', look: 'vintage', amount: 1 }]],
    ['brighter', [{ kind: 'brightness', amount: 1 }]],
    ["it's too dark", [{ kind: 'brightness', amount: 1 }]],
    ['darker and moodier', [{ kind: 'brightness', amount: -1 }]],
    ['shorter', [{ kind: 'length', direction: 'shorter' }]],
    ['make it longer', [{ kind: 'length', direction: 'longer' }]],
    ['change the music', [{ kind: 'music' }]],
    ['use sadder music', [{ kind: 'music', mood: 'emotional' }]],
    ['swap the song for something chill', [{ kind: 'music', mood: 'chill' }]],
    ['put the best shot first', [{ kind: 'bestFirst' }]],
    ['make captions bigger', [{ kind: 'captionSize', amount: 1 }]],
    ['smaller subtitles', [{ kind: 'captionSize', amount: -1 }]],
    ['remove the 3rd clip', [{ kind: 'removeClip', index: 3 }]],
    ['delete the last shot', [{ kind: 'removeClip', index: -1 }]],
    ['get rid of the second one', [{ kind: 'removeClip', index: 2 }]],
    ['use only the beach photos', [{ kind: 'keepOnly', query: 'beach', media: 'image' }]],
    ['only videos', [{ kind: 'keepOnly', media: 'video' }]],
    ['more', [{ kind: 'more' }]],
    ['even more', [{ kind: 'more' }]],
    ['a bit less', [{ kind: 'less' }]],
    ['undo that', [{ kind: 'undo' }]],
    ['go back to before', [{ kind: 'undo' }]],
    ['start over', [{ kind: 'revert' }]],
    ['add captions', [{ kind: 'edit', action: { op: 'captions' } }]],
    ['make it 15 s', [{ kind: 'edit', action: { op: 'length', seconds: 15 } }]],
  ])('%s', (text, expected) => {
    expect(parseChatRequest(text)).toEqual(expected)
  })

  it('handles several asks in one message', () => {
    expect(parseChatRequest('more cinematic and brighter, and add captions')).toEqual([
      { kind: 'look', look: 'cinematic', amount: 1 },
      { kind: 'brightness', amount: 1 },
      { kind: 'edit', action: { op: 'captions' } },
    ])
  })

  it('does not double "faster" as a speed change', () => {
    expect(parseChatRequest('faster please').map((i) => i.kind)).toEqual(['look'])
  })

  it('returns nothing for requests it does not understand', () => {
    expect(parseChatRequest('hmm what do you think')).toEqual([])
    expect(parseChatRequest('')).toEqual([])
  })
})

describe('normalizeIntents', () => {
  it('validates, clamps and de-duplicates model output', () => {
    expect(
      normalizeIntents([
        { intent: 'cinematic', number: 7, text: '' },
        { intent: 'cinematic', number: 1, text: '' },
        { intent: 'nonsense', number: 0, text: '' },
        { intent: 'music', number: 0, text: 'Cinematic' },
        { intent: 'remove_clip', number: 0, text: '' },
        { intent: 'zoom', number: 80, text: '' },
        { intent: 'darker', number: 0, text: '' },
      ]),
    ).toEqual([
      { kind: 'look', look: 'cinematic', amount: 3 },
      { kind: 'music', mood: 'cinematic' },
      { kind: 'edit', action: { op: 'zoom', intensity: 0.8 } },
      { kind: 'brightness', amount: -1 },
    ])
    expect(normalizeIntents('nope')).toEqual([])
  })

  it('keeps a control intent alone', () => {
    expect(
      normalizeIntents([
        { intent: 'brighter', number: 1 },
        { intent: 'undo', number: 0 },
      ]),
    ).toEqual([{ kind: 'undo' }])
  })
})

describe('resolveFollowUp', () => {
  const prev = parseChatRequest('more cinematic and brighter')
  it('"more" repeats the last scalable intents', () => {
    expect(resolveFollowUp('more', prev)).toEqual([
      { kind: 'look', look: 'cinematic', amount: 1 },
      { kind: 'brightness', amount: 1 },
    ])
  })
  it('"less" walks them back', () => {
    expect(resolveFollowUp('less', prev)).toEqual([
      { kind: 'look', look: 'cinematic', amount: -1 },
      { kind: 'brightness', amount: -1 },
    ])
  })
  it('flips length and ignores one-off asks', () => {
    expect(resolveFollowUp('less', [{ kind: 'length', direction: 'shorter' }])).toEqual([
      { kind: 'length', direction: 'longer' },
    ])
    expect(resolveFollowUp('more', [{ kind: 'bestFirst' }])).toEqual([])
  })
  it('intentToRaw round-trips through normalizeIntents', () => {
    const all = [
      'much more cinematic',
      'darker',
      'shorter',
      'use sadder music',
      'put the best shot first',
      'smaller captions',
      'remove the last clip',
      'use only the beach photos',
      'make it 15 s',
      'undo',
    ].flatMap((t) => parseChatRequest(t))
    expect(normalizeIntents(all.map(intentToRaw)).length).toBeGreaterThan(0)
    for (const i of all) expect(normalizeIntents([intentToRaw(i)])).toEqual([i])
  })

  it('describes every intent', () => {
    for (const t of ['more cinematic', 'change the music', 'remove the 2nd clip', 'undo'])
      for (const i of parseChatRequest(t)) expect(describeIntent(i).length).toBeGreaterThan(3)
  })
})

/** Three 4 s landscape videos (10 s sources) plus a 3 s photo. */
const reel = () => {
  const { p, clips, assets } = projectWithMain([4 * SEC, 4 * SEC, 4 * SEC])
  const photo = asset({ kind: 'image', name: 'beach-sunset.jpg', width: 1080, height: 1920 })
  assets[photo.id] = photo
  clips.push(insertMediaClip(p, { trackId: mainTrack(p).id, asset: photo, duration: 3 * SEC }))
  return { p, clips, assets }
}

describe('applyLook', () => {
  it('cinematic: colour, film filter, bars, longer shots, dissolves, slow push-in, music mood', () => {
    const { p, assets } = reel()
    const before = projectDuration(p)
    const r = applyLook(p, 'cinematic', 1, {
      assets,
      filter: { ref: 'pack/film', intensity: 0.6 },
    })
    const clips = main(p)
    expect(clips[0]!.adjustments).toMatchObject({
      contrast: 10,
      saturation: -10,
      grain: 12,
      vignette: 18,
    })
    expect(clips.every((c) => c.filter?.ref === 'pack/film')).toBe(true)
    expect(p.settings.letterbox).toBe(1.9) // landscape footage → widescreen band
    expect(projectDuration(p)).toBeGreaterThan(before)
    expect(clips.slice(1).every((c) => c.transitionIn?.type === 'dissolve')).toBe(true)
    expect(clips[0]!.transform.scale.keyframes.at(-1)!.value).toBeCloseTo(1.06)
    expect(clips[3]!.autoMotion).toBe('zoomIn')
    expect(r.musicMood).toBe('cinematic')
    expect(r.changes.length).toBeGreaterThanOrEqual(5)
    valid(p)
  })

  it('is deterministic', () => {
    const a = reel()
    const b = reel()
    applyLook(a.p, 'cinematic', 1, { assets: a.assets })
    applyLook(b.p, 'cinematic', 1, { assets: b.assets })
    const strip = (p: Project) => main(p).map(({ id: _i, assetId: _a, name: _n, ...c }) => c)
    expect(strip(a.p)).toEqual(strip(b.p))
  })

  it('"more" strengthens and "less" walks it back to the start', () => {
    const { p, assets } = reel()
    const filter = { ref: 'pack/film', intensity: 0.6 }
    applyLook(p, 'cinematic', 1, { assets, filter })
    applyLook(p, 'cinematic', 1, { assets, filter })
    expect(p.settings.letterbox).toBe(2.35)
    expect(main(p)[0]!.adjustments.contrast).toBe(20)
    expect(main(p)[0]!.filter!.intensity).toBeCloseTo(0.8)
    applyLook(p, 'cinematic', -1, { assets })
    applyLook(p, 'cinematic', -1, { assets })
    expect(p.settings.letterbox).toBeUndefined()
    expect(main(p)[0]!.adjustments.contrast).toBe(0)
    expect(main(p).some((c) => c.transitionIn)).toBe(false)
    expect(main(p)[3]!.autoMotion).toBe('none')
    valid(p)
  })

  it('vertical footage gets slight bars', () => {
    const p = project()
    const a = asset({ width: 1080, height: 1920 })
    insertMediaClip(p, { trackId: mainTrack(p).id, asset: a, duration: 4 * SEC })
    stepLetterbox(p, { [a.id]: a }, 1)
    expect(p.settings.letterbox).toBe(0.7)
    expect(letterboxBar(0.7)).toBe(188)
    expect(letterboxBar(1.9)).toBe(675)
    expect(letterboxBar(undefined)).toBe(0)
  })

  it('energetic: shorter shots, whip cuts, punch-ins, richer colour', () => {
    const { p, assets } = reel()
    const before = projectDuration(p)
    const r = applyLook(p, 'energetic', 1, { assets })
    expect(projectDuration(p)).toBeLessThan(before)
    expect(main(p)[2]!.transitionIn?.type).toBe('whip')
    expect(main(p).some((c) => c.autoZoom)).toBe(true)
    expect(main(p)[0]!.adjustments.saturation).toBe(15)
    expect(r.musicMood).toBe('energetic')
    valid(p)
  })

  it('talking reels keep their cuts and get fewer transitions', () => {
    const { p, assets } = reel()
    buildCaptions(p, { [main(p)[0]!.assetId]: words(20) }, captionStyle())
    const durations = main(p).map((c) => c.duration)
    applyLook(p, 'calm', 1, { assets })
    // Videos keep their length (no chopped sentences); only the photo got longer.
    expect(
      main(p)
        .slice(0, 3)
        .map((c) => c.duration),
    ).toEqual(durations.slice(0, 3))
    expect(main(p)[3]!.duration).toBeGreaterThan(durations[3]!)
    expect(main(p).filter((c) => c.transitionIn).length).toBe(1)
    valid(p)
  })

  it('every look is valid on every footage mix', () => {
    for (const look of Object.keys(LOOKS) as Array<keyof typeof LOOKS>) {
      const { p, assets } = reel()
      applyLook(p, look, 1, { assets })
      applyLook(p, look, 2, { assets })
      applyLook(p, look, -3, { assets })
      expect(validateProject(p)).toEqual([])
    }
  })
})

describe('clip-level style ops', () => {
  it('retimes shots and keeps the music covering the reel', () => {
    const { p, assets } = reel()
    const song = asset({ kind: 'audio', duration: 60 * SEC })
    assets[song.id] = song
    insertMusicClip(p, { asset: song })
    retimeShots(p, 1.25, assets)
    const music = p.tracks.find((t) => t.kind === 'audio')!.clips[0]!
    expect(music.duration).toBe(projectDuration(p))
    retimeShots(p, 0.5, assets)
    expect(p.tracks.find((t) => t.kind === 'audio')!.clips[0]!.duration).toBe(projectDuration(p))
    valid(p)
  })

  it('brighter / darker', () => {
    const { p } = reel()
    adjustBrightness(p, 1)
    expect(main(p)[0]!.adjustments).toMatchObject({ brightness: 12, exposure: 6, shadows: 8 })
    adjustBrightness(p, -1)
    expect(main(p)[0]!.adjustments.brightness).toBe(0)
  })

  it('bigger captions, and a clear error without captions', () => {
    const { p } = reel()
    expect(() => scaleCaptions(p, 1)).toThrow(/no captions/i)
    buildCaptions(p, { [main(p)[0]!.assetId]: words(5) }, captionStyle())
    scaleCaptions(p, 1)
    expect(p.captions!.style.base.fontSize).toBe(86)
  })

  it('removes the n-th / last clip', () => {
    const { p, clips } = reel()
    removeMainClip(p, 3)
    expect(main(p).map((c) => c.id)).toEqual([clips[0]!.id, clips[1]!.id, clips[3]!.id])
    removeMainClip(p, -1)
    expect(main(p)).toHaveLength(2)
    expect(() => removeMainClip(p, 9)).toThrow(/no clip 9/)
    valid(p)
  })

  it('moves a shot to the front', () => {
    const { p, clips } = reel()
    expect(moveToFront(p, clips[2]!.id).changes[0]).toMatch(/shot 3/)
    expect(main(p)[0]!.id).toBe(clips[2]!.id)
    expect(main(p)[0]!.transitionIn).toBeUndefined()
    valid(p)
  })

  it('keeps only the matching media', () => {
    const { p, assets, clips } = reel()
    keepOnly(p, assets, { query: 'beach', media: 'image' })
    expect(main(p).map((c) => c.id)).toEqual([clips[3]!.id])
    const r = reel()
    expect(() => keepOnly(r.p, r.assets, { query: 'mountain' })).toThrow(/file name/)
    keepOnly(r.p, r.assets, { media: 'video' })
    expect(main(r.p)).toHaveLength(3)
    expect(nameMatches('IMG_2041 Beaches-day.JPG', 'beach')).toBe(true)
    expect(nameMatches('IMG_2041.jpg', 'beach')).toBe(false)
  })
})

describe('fingerprintPlan', () => {
  it('hashes small files whole and samples big ones', () => {
    expect(fingerprintPlan(10)).toEqual({ prefix: 'rf1:10:', ranges: [[0, 10]] })
    const S = FINGERPRINT_SAMPLE
    const big = fingerprintPlan(100 * S + 7)
    expect(big.ranges).toHaveLength(3)
    expect(big.ranges[0]).toEqual([0, S])
    expect(big.ranges[2]).toEqual([99 * S + 7, 100 * S + 7])
    for (const [a, b] of big.ranges) expect(b - a).toBe(S)
  })
})
