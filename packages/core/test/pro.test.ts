/** Pro features: auto zoom, transcript cutting, cover, caption tracks / translation timing. */
import { describe, expect, it } from 'vitest'
import {
  Project,
  Word,
  addCaptionTrack,
  applyAutoZoom,
  buildCaptions,
  captionPhrases,
  coverTime,
  describeAction,
  normalizeActions,
  parseEditRequest,
  fillerCutRanges,
  keepCaptions,
  longPauses,
  pauseCutRanges,
  projectDuration,
  punchKeyframes,
  removeAutoZoom,
  removeTimelineRanges,
  setCover,
  showCaptionTrack,
  splitWords,
  spokenLanguage,
  transcriptFillers,
  translatedWords,
  validateProject,
  withCover,
  wordsCutRange,
  zoomFactor,
  zoomMoments,
  type MediaClip,
} from '../src/index.ts'
import { captionStyle, projectWithMain, words } from './helpers.ts'

const w = (text: string, start: number, end: number, extra: Partial<Word> = {}): Word =>
  Word.parse({ text, start, end, ...extra })

const mainClips = (p: Project): MediaClip[] =>
  p.tracks.find((t) => t.kind === 'main')!.clips as MediaClip[]

describe('auto zoom', () => {
  it('punches in smoothly and comes back, sorted and inside the clip', () => {
    const keys = punchKeyframes([{ start: 1_000_000, end: 1_300_000 }], 4_000_000, 1, 1.12)
    expect(keys.map((k) => k.value)).toEqual([1, 1.12, 1.12, 1])
    expect(keys.map((k) => k.easing)).toEqual(['easeInOut', 'easeOut', 'linear', 'easeInOut'])
    for (let i = 1; i < keys.length; i++) expect(keys[i]!.t).toBeGreaterThan(keys[i - 1]!.t)
    expect(keys.at(-1)!.t).toBeLessThanOrEqual(4_000_000)
  })

  it('merges punches that would overlap into one hold', () => {
    const keys = punchKeyframes(
      [
        { start: 1_000_000, end: 1_200_000 },
        { start: 1_500_000, end: 1_700_000 },
      ],
      5_000_000,
      1,
      1.1,
    )
    expect(keys.filter((k) => k.easing === 'easeOut')).toHaveLength(1)
  })

  it('places punch-ins on emphasised words, replaces its own keyframes, keeps user zooms', () => {
    const { p, assets } = projectWithMain([4_000_000, 4_000_000])
    buildCaptions(
      p,
      {
        [mainClips(p)[0]!.assetId]: [w('Huge', 1_000_000, 1_300_000, { emphasis: true })],
        [mainClips(p)[1]!.assetId]: [w('NOW', 2_000_000, 2_400_000, { emphasis: true })],
      },
      captionStyle(),
    )
    const moments = zoomMoments(p)
    expect(moments.map((m) => m.start)).toEqual([1_000_000, 6_000_000])
    expect(applyAutoZoom(p, moments, { intensity: 0.5 })).toBe(2)
    const [a, b] = mainClips(p)
    expect(a!.autoZoom).toEqual({ intensity: 0.5 })
    expect(Math.max(...a!.transform.scale.keyframes.map((k) => k.value))).toBeCloseTo(
      zoomFactor(0.5),
    )
    expect(b!.transform.scale.keyframes[1]!.t).toBe(2_060_000)
    expect(validateProject(p, assets)).toEqual([])

    // Re-running at another intensity replaces, never stacks.
    applyAutoZoom(p, moments, { intensity: 1 })
    expect(Math.max(...a!.transform.scale.keyframes.map((k) => k.value))).toBeCloseTo(1.2)
    expect(a!.transform.scale.keyframes).toHaveLength(4)

    // A user scale animation is left alone.
    b!.transform.scale.keyframes = [{ t: 0, value: 2, easing: 'linear' }]
    delete b!.autoZoom
    applyAutoZoom(p, moments, { intensity: 0.2 })
    expect(b!.transform.scale.keyframes).toEqual([{ t: 0, value: 2, easing: 'linear' }])
    expect(removeAutoZoom(p)).toBe(1)
    expect(a!.transform.scale.keyframes).toEqual([])
  })

  it('falls back to keywords, thins to one per gap, and uses bars without speech', () => {
    const ws = [
      w('I', 0, 100_000),
      w('made', 200_000, 400_000),
      w('$500', 500_000, 900_000),
      w('in', 1_000_000, 1_100_000),
      w('3', 1_200_000, 1_400_000),
      w('days!', 3_000_000, 3_400_000),
    ]
    expect(
      zoomMoments({ captions: { words: ws } as never, markers: [] }).map((m) => m.start),
    ).toEqual([500_000, 3_000_000])
    const markers = Array.from({ length: 20 }, (_, i) => ({
      id: `b${i}`,
      t: i * 500_000,
      kind: 'beat' as const,
    }))
    expect(zoomMoments({ markers }).map((m) => m.start)).toEqual([0, 4_000_000, 8_000_000])
  })
})

describe('transcript cutting', () => {
  const talk = [
    w('So', 0, 300_000),
    w('um', 400_000, 600_000),
    w('this', 700_000, 1_000_000),
    w('is,', 1_100_000, 1_300_000),
    w('like,', 1_400_000, 1_600_000),
    w('huge', 2_800_000, 3_200_000),
    w('like', 3_300_000, 3_500_000),
    w('magic', 3_550_000, 3_900_000),
  ]

  it('finds fillers ("um", comma-"like") but not "like" used as a word', () => {
    expect(transcriptFillers(talk)).toEqual([false, true, false, false, true, false, false, false])
  })

  it('finds long pauses and the ranges that shorten them', () => {
    expect(longPauses(talk)).toEqual([{ after: 4, start: 1_600_000, end: 2_800_000 }])
    expect(pauseCutRanges(talk)).toEqual([{ start: 1_750_000, end: 2_650_000 }])
  })

  it('cuts a word selection up to the next word, and filler ranges stay between words', () => {
    expect(wordsCutRange(talk, 2, 3)).toEqual({ start: 700_000, end: 1_400_000 })
    expect(wordsCutRange(talk, 7, 7)).toEqual({ start: 3_550_000, end: 3_900_000 })
    expect(fillerCutRanges(talk)).toEqual([
      { start: 360_000, end: 640_000 },
      { start: 1_360_000, end: 1_640_000 },
    ])
  })

  it('ripple-deletes timeline ranges across clips and re-anchors the captions', () => {
    const { p, assets } = projectWithMain([4_000_000, 4_000_000])
    const [c0, c1] = mainClips(p)
    buildCaptions(
      p,
      {
        [c0!.assetId]: words(8, { len: 400_000, gap: 100_000 }),
        [c1!.assetId]: words(8, { len: 400_000, gap: 100_000 }),
      },
      captionStyle(),
    )
    const before = p.captions!.words.length
    // Words 2..3 of the first clip, and a range spanning the cut between the clips.
    const removed = removeTimelineRanges(p, [
      wordsCutRange(p.captions!.words, 2, 3),
      { start: 3_500_000, end: 4_500_000 },
    ])
    expect(removed).toBe(1_000_000 + 1_000_000)
    expect(projectDuration(p)).toBe(8_000_000 - removed)
    expect(p.captions!.words.length).toBe(before - 4)
    expect(p.captions!.words.map((x) => x.text).slice(0, 4)).toEqual(['w0', 'w1', 'w4', 'w5'])
    expect(validateProject(p, assets)).toEqual([])
  })
})

describe('cover', () => {
  it('stores a clamped cover and draws the title as a locked text clip in a copy', () => {
    const { p } = projectWithMain([3_000_000])
    setCover(p, { t: 9_000_000, title: '  My day  ', style: 'box', position: 'top' })
    expect(p.cover).toEqual({ t: 2_999_999, title: 'My day', style: 'box', position: 'top' })
    expect(coverTime(p)).toBe(2_999_999)
    const shown = withCover(p)
    const track = shown.tracks.at(-1)!
    expect(track.kind).toBe('text')
    const clip = track.clips[0]!
    expect(clip.type === 'text' && clip.text).toBe('My day')
    expect(clip.type === 'text' && clip.style.backgroundColor).toBe('#FFFFFFF0')
    expect(p.tracks).toHaveLength(shown.tracks.length - 1) // original untouched
    setCover(p, { t: 0, title: ' ', style: 'bold', position: 'middle' })
    expect(p.cover?.title).toBeUndefined()
    expect(withCover(p).tracks).toHaveLength(p.tracks.length)
    setCover(p, undefined)
    expect(p.cover).toBeUndefined()
  })
})

describe('caption tracks and translation timing', () => {
  it('groups words into phrases at punctuation, pauses and length', () => {
    const ws = [
      w('Hello', 0, 200_000),
      w('there.', 250_000, 500_000),
      w('How', 600_000, 800_000),
      w('are', 1_500_000, 1_700_000),
      w('you', 1_750_000, 1_900_000),
    ]
    expect(captionPhrases(ws).map((p) => p.text)).toEqual(['Hello there.', 'How', 'are you'])
  })

  it('spreads a translation over the phrase span and keeps untranslated phrases', () => {
    const ws = [w('Hello', 0, 200_000), w('there.', 250_000, 1_000_000, { emphasis: true })]
    const ph = captionPhrases(ws)
    const out = translatedWords(ws, ph, ['Hola a todos.'])
    expect(out.map((x) => x.text)).toEqual(['Hola', 'a', 'todos.'])
    expect(out[0]!.start).toBe(0)
    expect(out.at(-1)!.end).toBe(1_000_000)
    expect(out.filter((x) => x.emphasis).map((x) => x.text)).toEqual(['todos.'])
    expect(translatedWords(ws, ph, ['']).map((x) => x.text)).toEqual(['Hello', 'there.'])
    expect(splitWords('こんにちは世界です')).toEqual(['こんに', 'ちは世', '界です'])
  })

  it('keeps translated words out of pauses and filler words', () => {
    const ws = [
      w('um', 0, 200_000, { filler: true }),
      w('leaving', 800_000, 1_200_000),
      w('it', 1_250_000, 1_400_000),
      w('open', 1_900_000, 2_300_000),
    ]
    const ph = [{ from: 0, to: 3, text: 'leaving it open' }]
    const out = translatedWords(ws, ph, ['dejarla siempre abierta'])
    expect(out).toHaveLength(3)
    for (const x of out) {
      const inSpeech = [
        [800_000, 1_400_000],
        [1_900_000, 2_300_000],
      ].some(([a, b]) => x.start >= a! && x.end <= b!)
      expect(inSpeech, `${x.text} ${x.start}-${x.end}`).toBe(true)
    }
    expect(out.map((x) => x.start)).toEqual(out.map((x) => x.start).toSorted((a, b) => a - b))
  })

  it('adds a language, swaps back, and stored tracks follow cuts', () => {
    const { p } = projectWithMain([4_000_000])
    const c0 = mainClips(p)[0]!
    buildCaptions(p, { [c0.assetId]: words(4, { len: 400_000, gap: 100_000 }) }, captionStyle(), {
      language: 'en',
    })
    const english = p.captions!.words.map((x) => x.text)
    addCaptionTrack(p, {
      language: 'es',
      words: p.captions!.words.map((x) => ({ ...x, text: `es-${x.text}` })),
    })
    expect(p.captions!.language).toBe('es')
    expect(p.captionTracks!.map((t) => t.language)).toEqual(['en'])
    // Cut the second word: both languages lose it.
    removeTimelineRanges(p, [{ start: 500_000, end: 1_000_000 }])
    expect(p.captions!.words.map((x) => x.text)).toEqual(['es-w0', 'es-w2', 'es-w3'])
    showCaptionTrack(p, p.captionTracks![0]!.id)
    expect(p.captions!.language).toBe('en')
    expect(p.captions!.words.map((x) => x.text)).toEqual(english.filter((t) => t !== 'w1'))
    expect(p.captions!.words[1]!.start).toBe(500_000)
    expect(p.captionTracks!.map((t) => t.language)).toEqual(['es'])
  })
})

describe('captions through a re-cut', () => {
  const setup = () => {
    const { p } = projectWithMain([4_000_000])
    const c0 = p.tracks.find((t) => t.kind === 'main')!.clips[0] as MediaClip
    buildCaptions(p, { [c0.assetId]: words(4, { len: 400_000, gap: 600_000 }) }, captionStyle(), {
      language: 'en',
    })
    return { p, c0 }
  }

  it('keeps translated and corrected words, in every language, on the new cuts', () => {
    const { p, c0 } = setup()
    p.captions!.words[2]!.text = 'fixed'
    addCaptionTrack(p, {
      language: 'es',
      words: p.captions!.words.map((x) => ({ ...x, text: `es-${x.text}` })),
    })
    // The second half of the clip becomes the whole reel.
    keepCaptions(p, () => {
      c0.in += 2_000_000
      c0.duration = 2_000_000
    })
    expect(p.captions!.language).toBe('es')
    expect(p.captions!.words.map((x) => [x.text, x.start])).toEqual([
      ['es-fixed', 0],
      ['es-w3', 1_000_000],
    ])
    expect(p.captionTracks![0]!.words.map((x) => x.text)).toEqual(['fixed', 'w3'])
  })

  it('listens for the spoken language, not the translation on screen', () => {
    const { p } = setup()
    expect(spokenLanguage(p)).toBe('en')
    addCaptionTrack(p, { language: 'hi', words: p.captions!.words })
    expect(spokenLanguage(p)).toBe('en')
    showCaptionTrack(p, p.captionTracks![0]!.id)
    expect(p.captions!.language).toBe('en')
    expect(spokenLanguage(p)).toBe('en')
    showCaptionTrack(p, p.captionTracks![0]!.id)
    expect([p.captions!.language, spokenLanguage(p)]).toEqual(['hi', 'en'])
    expect(spokenLanguage(null)).toBe('auto')
  })
})

describe('ask to edit (keyword parser)', () => {
  const ops = (q: string) => parseEditRequest(q)
  it.each([
    ['make it 15 s', [{ op: 'length', seconds: 15 }]],
    ['cut it to 20 seconds', [{ op: 'length', seconds: 20 }]],
    ['keep it under a minute', [{ op: 'length', seconds: 60 }]],
    ['add captions', [{ op: 'captions' }]],
    ['remove silences', [{ op: 'silences', pace: 'tight' }]],
    ['cut all the pauses fast', [{ op: 'silences', pace: 'fast' }]],
    ['get rid of the ums', [{ op: 'fillers' }]],
    ['make the hook punchier', [{ op: 'hook' }]],
    ['zoom on key words', [{ op: 'zoom', intensity: 0.5 }]],
    ['subtle zoom', [{ op: 'zoom', intensity: 0.25 }]],
    ['translate the captions to Spanish', [{ op: 'translate', language: 'es' }]],
    // Comparatives change the speed it has now; a named speed sets it.
    ['speed it up', [{ op: 'speed', factor: 1.25, relative: true }]],
    ['make it faster', [{ op: 'speed', factor: 1.25, relative: true }]],
    ['a bit slower', [{ op: 'speed', factor: 0.909, relative: true }]],
    ['slow it down a lot', [{ op: 'speed', factor: 0.667, relative: true }]],
    ['twice as fast', [{ op: 'speed', factor: 2, relative: true }]],
    ['play at 2x', [{ op: 'speed', factor: 2 }]],
    ['half speed', [{ op: 'speed', factor: 0.5 }]],
    ['back to normal speed', [{ op: 'speed', factor: 1 }]],
    // The first / last seconds are a cut at one end, never a 3 s (→ 5 s) reel.
    ['cut the first 3 seconds', []],
    ['remove 4 seconds from the end', []],
    ['sync to the beat', [{ op: 'beats' }]],
    ['add captions and remove silences', [{ op: 'silences', pace: 'tight' }, { op: 'captions' }]],
    ['hello there', []],
  ])('%s', (q, expected) => {
    expect(ops(q)).toEqual(expected)
  })

  it('normalises model output: clamps, drops unknown ops and duplicates, caps the count', () => {
    expect(
      normalizeActions([
        { op: 'zoom', number: 80, text: '' },
        { op: 'zoom', number: 0.2, text: '' },
        { op: 'length', number: 0.5, text: '' },
        { op: 'delete_everything', number: 0, text: '' },
        { op: 'translate', number: 0, text: 'German' },
        { op: 'translate', number: 0, text: 'klingon' },
        { op: 'speed', number: 9, text: '' },
        { op: 'silences', number: 0, text: 'weird' },
        { op: 'captions', number: 0, text: '' },
      ]),
    ).toEqual([
      { op: 'zoom', intensity: 0.8 },
      { op: 'translate', language: 'de' },
      { op: 'speed', factor: 4 },
      { op: 'silences', pace: 'tight' },
    ])
    expect(normalizeActions('nope')).toEqual([])
    // A relative speed needs a direction; the model says "relative" in `text`.
    expect(normalizeActions([{ op: 'speed', number: 0.8, text: 'relative' }])).toEqual([
      { op: 'speed', factor: 0.8, relative: true },
    ])
    expect(normalizeActions([{ op: 'speed', number: 1, relative: true }])).toEqual([])
    expect(describeAction({ op: 'translate', language: 'es' })).toBe(
      'Translate captions to Spanish',
    )
  })
})
