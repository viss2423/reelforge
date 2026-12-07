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
  insertMediaClip,
  keepOnly,
  letterboxBar,
  mainClipAt,
  mainTrack,
  moveShot,
  moveToFront,
  muteShot,
  shotSpeed,
  trimShot,
  nameMatches,
  normalizeIntents,
  parseChatRequest,
  projectDuration,
  reelLength,
  removeMainClip,
  resolveFollowUp,
  retimeShots,
  scaleCaptions,
  stepLetterbox,
  validateProject,
  insertMusicClip,
  intentToRaw,
  type ChatIntent,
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
    ['make captions bigger', [{ kind: 'captionSize', amount: 1, target: 'captions' }]],
    ['smaller subtitles', [{ kind: 'captionSize', amount: -1, target: 'captions' }]],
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
    ['delete clip 2', [{ kind: 'removeClip', index: 2 }]],
    ['make the first clip shorter', [{ kind: 'clipTrim', index: 1 }]],
    ['trim the third clip a bit', [{ kind: 'clipTrim', index: 3 }]],
    ['trim the 3rd clip to 2 seconds', [{ kind: 'clipTrim', index: 3, seconds: 2 }]],
    ['cut the 3rd clip to 2.5s', [{ kind: 'clipTrim', index: 3, seconds: 2.5 }]],
    ['cut the 3rd clip short', [{ kind: 'clipTrim', index: 3 }]],
    ['the first clip is too long', [{ kind: 'clipTrim', index: 1 }]],
    ['slow motion on the second clip', [{ kind: 'clipSpeed', index: 2, factor: 0.5 }]],
    ['slow mo the 2nd clip', [{ kind: 'clipSpeed', index: 2, factor: 0.5 }]],
    ['speed up the last clip', [{ kind: 'clipSpeed', index: -1, factor: 1.5, relative: true }]],
    ['play clip 3 at 2x', [{ kind: 'clipSpeed', index: 3, factor: 2 }]],
    ['make clip two faster', [{ kind: 'clipSpeed', index: 2, factor: 1.5, relative: true }]],
    [
      'take the second clip and slow it down',
      [{ kind: 'clipSpeed', index: 2, factor: 0.667, relative: true }],
    ],
    // Relative asks change the clip's current speed; a named speed or preset sets it.
    [
      'slow clip 2 down even more',
      [{ kind: 'clipSpeed', index: 2, factor: 0.667, relative: true }],
    ],
    ['make clip 3 a bit faster', [{ kind: 'clipSpeed', index: 3, factor: 1.25, relative: true }]],
    [
      'even more slow mo on clip 2',
      [{ kind: 'clipSpeed', index: 2, factor: 0.667, relative: true }],
    ],
    ['make clip 2 twice as fast', [{ kind: 'clipSpeed', index: 2, factor: 2, relative: true }]],
    ['clip 2 at half speed', [{ kind: 'clipSpeed', index: 2, factor: 0.5 }]],
    ['clip 2 back to normal speed', [{ kind: 'clipSpeed', index: 2, factor: 1 }]],
    ['mute clip 2', [{ kind: 'clipMute', index: 2 }]],
    ['remove the audio from the first clip', [{ kind: 'clipMute', index: 1 }]],
    ['move the last clip to the start', [{ kind: 'clipMove', index: -1, to: 'start' }]],
    ['put the second clip first', [{ kind: 'clipMove', index: 2, to: 'start' }]],
    ['start with the 4th clip', [{ kind: 'clipMove', index: 4, to: 'start' }]],
    ['move clip 1 to the end', [{ kind: 'clipMove', index: 1, to: 'end' }]],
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

  it('reads several clip asks, and keeps reel-wide asks reel-wide', () => {
    expect(parseChatRequest('mute clip 2 and slow mo clip 3, then make it brighter')).toEqual([
      { kind: 'clipMute', index: 2 },
      { kind: 'clipSpeed', index: 3, factor: 0.5 },
      { kind: 'brightness', amount: 1 },
    ])
    expect(parseChatRequest('remove the second clip and make it shorter')).toEqual([
      { kind: 'removeClip', index: 2 },
      { kind: 'length', direction: 'shorter' },
    ])
    expect(parseChatRequest('remove the 2nd clip and slow down the 3rd')).toEqual([
      { kind: 'clipSpeed', index: 3, factor: 0.667, relative: true },
      { kind: 'removeClip', index: 2 },
    ])
    // A length the clip parser cannot read is never applied to the whole reel.
    expect(parseChatRequest('make the first clip longer')).toEqual([])
    // A part of a clip or a cut by an amount is the model's call.
    expect(parseChatRequest('trim the first 2 seconds of clip 3')).toEqual([])
    expect(parseChatRequest('trim 2 seconds off the 3rd clip')).toEqual([])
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

  it('validates clip intents: a clip position is required, values are clamped', () => {
    expect(
      normalizeIntents([
        { intent: 'clip_trim', number: 2, text: '', clip: 3 },
        { intent: 'clip_trim', number: 0, text: '', clip: 1 },
        { intent: 'clip_speed', number: 0.5, text: '', clip: 2 },
        { intent: 'clip_speed', number: 9, text: '', clip: 4 },
        { intent: 'clip_speed', number: 0, text: '', clip: 5 },
        { intent: 'clip_mute', number: 0, text: '', clip: 0 },
        { intent: 'clip_to_start', number: 0, text: '', clip: -3 },
      ]),
    ).toEqual([
      { kind: 'clipTrim', index: 3, seconds: 2 },
      { kind: 'clipTrim', index: 1 },
      { kind: 'clipSpeed', index: 2, factor: 0.5 },
      { kind: 'clipSpeed', index: 4, factor: 4 },
      { kind: 'clipMove', index: -1, to: 'start' },
    ])
    // Relative: `number` is "how many times" (0 = one step, a fraction is its inverse).
    expect(
      normalizeIntents([
        { intent: 'clip_slower', number: 0, text: '', clip: 2 },
        { intent: 'clip_faster', number: 2, text: '', clip: 3 },
        { intent: 'clip_slower', number: 0.5, text: '', clip: 4 },
        { intent: 'clip_faster', number: 99, text: '', clip: 5 },
        { intent: 'clip_faster', number: 2, text: '', clip: 0 },
      ]),
    ).toEqual([
      { kind: 'clipSpeed', index: 2, factor: 0.667, relative: true },
      { kind: 'clipSpeed', index: 3, factor: 2, relative: true },
      { kind: 'clipSpeed', index: 4, factor: 0.5, relative: true },
      { kind: 'clipSpeed', index: 5, factor: 16, relative: true },
    ])
    // remove_clip takes the position from `clip` or (older answers) from `number`.
    expect(
      normalizeIntents([
        { intent: 'remove_clip', number: 0, text: '', clip: 2 },
        { intent: 'remove_clip', number: 3, text: '', clip: 0 },
      ]),
    ).toEqual([
      { kind: 'removeClip', index: 2 },
      { kind: 'removeClip', index: 3 },
    ])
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
  it('one clip: "more" slow motion is slower, "less" goes back towards normal speed', () => {
    const slow = { kind: 'clipSpeed', index: 2, factor: 0.5 } as const
    expect(resolveFollowUp('more', [slow])).toEqual([{ ...slow, factor: 0.33 }])
    expect(resolveFollowUp('less', [slow])).toEqual([{ ...slow, factor: 0.75 }])
    expect(resolveFollowUp('less', [{ ...slow, factor: 0.75 }])).toEqual([{ ...slow, factor: 1 }])
    expect(resolveFollowUp('more', [{ ...slow, factor: 1.5 }])).toEqual([{ ...slow, factor: 2.25 }])
    expect(resolveFollowUp('more', [{ kind: 'clipTrim', index: 1, seconds: 3 }])).toEqual([
      { kind: 'clipTrim', index: 1 },
    ])
    expect(resolveFollowUp('more', [{ kind: 'clipMute', index: 1 }])).toEqual([])
  })
  it('one clip, relative: "more" repeats the change, "less" takes back half of it', () => {
    const slower = { kind: 'clipSpeed', index: 2, factor: 0.667, relative: true } as const
    expect(resolveFollowUp('more', [slower])).toEqual([slower])
    const [back] = resolveFollowUp('less', [slower])
    expect(back).toMatchObject({ kind: 'clipSpeed', index: 2, relative: true })
    expect((back as { factor: number }).factor).toBeGreaterThan(1)
    expect((back as { factor: number }).factor).toBeLessThan(1 / 0.667)
    // Stored intents from before `relative` existed stay absolute.
    expect(resolveFollowUp('less', [{ kind: 'clipSpeed', index: 2, factor: 0.5 }])).toEqual([
      { kind: 'clipSpeed', index: 2, factor: 0.75 },
    ])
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
      'trim the 3rd clip to 2 seconds',
      'make the first clip shorter',
      'slow mo the 2nd clip',
      'slow down the 3rd clip',
      'make clip 4 a bit faster',
      'make clip 5 twice as fast',
      'mute clip 2',
      'move the last clip to the start',
      'move clip 1 to the end',
      'undo',
    ].flatMap((t) => parseChatRequest(t))
    expect(normalizeIntents(all.map(intentToRaw)).length).toBeGreaterThan(0)
    for (const i of all) expect(normalizeIntents([intentToRaw(i)])).toEqual([i])
  })

  it('describes every intent', () => {
    for (const t of [
      'more cinematic',
      'change the music',
      'remove the 2nd clip',
      'trim the 3rd clip to 2 seconds',
      'slow mo the 2nd clip',
      'mute the last clip',
      'put the second clip first',
      'undo',
    ])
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

  it('slower shots: music cut from late in the song starts earlier to cover the reel', () => {
    // A library track cut from its best section near the song's end, then slower shots
    // ("calmer", "more cinematic"): the tail has no more song, so the music stopped early.
    const { p, assets } = reel()
    const song = asset({ kind: 'audio', duration: 30 * SEC })
    assets[song.id] = song
    const reelEnd = projectDuration(p)
    insertMusicClip(p, { asset: song, sourceStart: 30 * SEC - reelEnd })
    retimeShots(p, 1.5, assets)
    const music = p.tracks.find((t) => t.kind === 'audio')!.clips[0]!
    expect(music.start).toBe(0)
    expect(music.duration).toBe(projectDuration(p))
    expect(music.type === 'audio' && music.in + music.duration).toBe(30 * SEC)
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
    removeMainClip(p, 3, {})
    expect(main(p).map((c) => c.id)).toEqual([clips[0]!.id, clips[1]!.id, clips[3]!.id])
    removeMainClip(p, -1, {})
    expect(main(p)).toHaveLength(2)
    expect(() => removeMainClip(p, 9, {})).toThrow(/no clip 9/)
    valid(p)
  })

  it('removing clips refits the music bed (no silent black tail in the export)', () => {
    const { p, assets } = reel()
    const song = asset({ kind: 'audio', duration: 60 * SEC })
    assets[song.id] = song
    insertMusicClip(p, { asset: song })
    const music = () => p.tracks.find((t) => t.kind === 'audio')!.clips[0]!
    expect(music().duration).toBe(projectDuration(p))
    removeMainClip(p, 2, assets)
    expect(music().duration).toBe(reelLength(p))
    expect(projectDuration(p)).toBe(reelLength(p))
    keepOnly(p, assets, { media: 'video' })
    expect(music().duration).toBe(reelLength(p))
    expect(projectDuration(p)).toBe(reelLength(p))
    valid(p)
  })

  it('moves a shot to the front', () => {
    const { p, clips } = reel()
    expect(moveToFront(p, clips[2]!.id).changes[0]).toMatch(/shot 3/)
    expect(main(p)[0]!.id).toBe(clips[2]!.id)
    expect(main(p)[0]!.transitionIn).toBeUndefined()
    valid(p)
  })

  it('finds the n-th clip, with a clear message when there is none', () => {
    const { p, clips } = reel()
    expect(mainClipAt(p, 2).id).toBe(clips[1]!.id)
    expect(mainClipAt(p, -1).id).toBe(clips[3]!.id)
    expect(() => mainClipAt(p, 7)).toThrow('There is no clip 7 (the reel has 4 clips)')
  })

  it('trims one clip to a length, or by about a third; the music follows', () => {
    const { p, clips, assets } = reel()
    const song = asset({ kind: 'audio', duration: 60 * SEC })
    assets[song.id] = song
    insertMusicClip(p, { asset: song })
    expect(trimShot(p, clips[2]!.id, 2, assets).changes).toEqual(['Clip 3: 4 s → 2 s'])
    expect(main(p).map((c) => c.duration)).toEqual([4 * SEC, 4 * SEC, 2 * SEC, 3 * SEC])
    trimShot(p, clips[0]!.id, undefined, assets)
    expect(main(p)[0]!.duration).toBe(2.8 * SEC)
    // Longer within the footage (10 s sources), and a photo just takes the length.
    expect(trimShot(p, clips[1]!.id, 30, assets).changes[0]).toMatch(/10 s \(all of its footage\)/)
    trimShot(p, clips[3]!.id, 5, assets)
    expect(main(p)[3]!.duration).toBe(5 * SEC)
    const music = p.tracks.find((t) => t.kind === 'audio')!.clips[0]!
    expect(music.duration).toBe(projectDuration(p))
    valid(p)
  })

  it('refuses to shorten a clip that is already very short', () => {
    const { p, clips, assets } = reel()
    trimShot(p, clips[0]!.id, 0.5, assets)
    expect(() => trimShot(p, clips[0]!.id, undefined, assets)).toThrow(/already very short/)
  })

  it('relative speed asks go the asked way from the clip speed as it is', () => {
    const { p, clips, assets } = reel()
    const song = asset({ kind: 'audio', duration: 120 * SEC })
    assets[song.id] = song
    insertMusicClip(p, { asset: song })
    // Applies one turn's clip speed intents as the editor does.
    const apply = (intents: readonly ChatIntent[]) => {
      for (const i of intents)
        if (i.kind === 'clipSpeed')
          shotSpeed(p, clips[i.index - 1]!.id, i.factor, assets, { relative: i.relative === true })
      return intents
    }
    const speed = (n: number) => main(p)[n - 1]!.speed
    const music = () => p.tracks.find((t) => t.kind === 'audio')!.clips[0]!.duration

    // Already slow: "slow it down more" is slower still, never back up to 0.75×.
    apply(parseChatRequest('slow mo clip 2'))
    expect(speed(2)).toBe(0.5)
    apply(parseChatRequest('slow clip 2 down more'))
    expect(speed(2)).toBeCloseTo(0.33, 2)
    expect(music()).toBe(projectDuration(p))

    // "Less" after slow motion moves back towards 1×.
    const slowMo = apply(parseChatRequest('slow motion on the second clip'))
    expect(speed(2)).toBe(0.5)
    apply(resolveFollowUp('less', slowMo))
    expect(speed(2)).toBe(0.75)

    // A 2× clip sped up goes faster, not back to 1.5×; "more" keeps going the same way.
    apply(parseChatRequest('play clip 1 at 2x'))
    const up = apply(parseChatRequest('speed up clip 1'))
    expect(speed(1)).toBe(3)
    apply(resolveFollowUp('more', up))
    expect(speed(1)).toBe(4)
    expect(shotSpeed(p, clips[0]!.id, 1.5, assets, { relative: true }).changes[0]).toMatch(
      /already as fast as it goes/,
    )
    // "Less" after "speed up" slows it a little.
    apply(resolveFollowUp('less', up))
    expect(speed(1)).toBeGreaterThan(3)
    expect(speed(1)).toBeLessThan(4)

    // An absolute "normal speed" resets.
    apply(parseChatRequest('clip 1 at normal speed'))
    expect(speed(1)).toBe(1)
    expect(music()).toBe(projectDuration(p))
    valid(p)
  })

  it('slow motion / speed on one clip; photos have no speed', () => {
    const { p, clips, assets } = reel()
    expect(shotSpeed(p, clips[1]!.id, 0.5, assets).changes[0]).toBe(
      'Clip 2 in slow motion (0.5×, 4 s → 8 s)',
    )
    expect(main(p)[1]!.speed).toBe(0.5)
    expect(main(p)[1]!.duration).toBe(8 * SEC)
    shotSpeed(p, clips[0]!.id, 2, assets)
    expect(main(p)[0]!.duration).toBe(2 * SEC)
    expect(() => shotSpeed(p, clips[3]!.id, 0.5, assets)).toThrow(/photo/)
    valid(p)
  })

  it('mutes one clip', () => {
    const { p, clips } = reel()
    expect(muteShot(p, clips[0]!.id).changes).toEqual(['Muted clip 1'])
    expect(main(p).map((c) => c.type === 'video' && c.audio.muted)).toEqual([
      true,
      false,
      false,
      false,
    ])
    expect(muteShot(p, clips[0]!.id).changes[0]).toMatch(/already muted/)
    expect(() => muteShot(p, clips[3]!.id)).toThrow(/no sound/)
  })

  it('moves one clip to the start or the end', () => {
    const { p, clips } = reel()
    expect(moveShot(p, clips[3]!.id, 'start').changes).toEqual(['Moved clip 4 to the start'])
    expect(main(p).map((c) => c.id)).toEqual([3, 0, 1, 2].map((i) => clips[i]!.id))
    moveShot(p, clips[3]!.id, 'end')
    expect(main(p).map((c) => c.id)).toEqual(clips.map((c) => c.id))
    expect(moveShot(p, clips[3]!.id, 'end').changes[0]).toMatch(/already at the end/)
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
  it('covers every byte of a large file with bounded chunks', () => {
    expect(fingerprintPlan(10)).toEqual({ prefix: 'rf2:10:', ranges: [[0, 10]] })
    const chunk = 4 * 1024 * 1024
    expect(fingerprintPlan(2 * chunk + 7).ranges).toEqual([
      [0, chunk],
      [chunk, 2 * chunk],
      [2 * chunk, 2 * chunk + 7],
    ])
  })
})
