/** The chat's plans: what each step does to a reel, and that lengths land exactly. */
import { describe, expect, it } from 'vitest'
import {
  clipTargets,
  correctedLength,
  describeReel,
  insertMediaClip,
  insertTextClip,
  isPlainAsk,
  mainTrack,
  meetGoal,
  parseChatRequest,
  planIntents,
  readSteps,
  reelLength,
  runStep,
  sec,
  settleLength,
  validateProject,
  type EditStep,
  type Project,
} from '../src/index.ts'
import { asset as makeAsset, project } from './helpers.ts'

const photos = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeAsset({ id, kind: 'image' }))
const video = makeAsset({ id: 'v' })
const assets = Object.fromEntries([...photos, video].map((a) => [a.id, a]))

const reel = (list = photos): Project => {
  const p = project()
  for (const asset of list) insertMediaClip(p, { asset, trackId: mainTrack(p).id })
  for (const c of mainTrack(p).clips) c.duration = Math.min(c.duration, sec(2))
  let at = 0
  for (const c of mainTrack(p).clips) {
    c.start = at
    at += c.duration
  }
  return p
}
const ids = (p: Project) =>
  mainTrack(p).clips.map((c) => (c.type === 'image' || c.type === 'video' ? c.assetId : c.type))
const lengths = (p: Project) => mainTrack(p).clips.map((c) => c.duration / 1e6)

const run = (p: Project, steps: EditStep[], goal?: { seconds: number; atMost: boolean }) => {
  const w = { assets, targets: clipTargets(p), pinned: new Set<string>() }
  const said = steps.flatMap((s) => runStep(p, s, w))
  const miss = goal ? meetGoal(p, goal, assets, w.pinned) : undefined
  expect(validateProject(p)).toEqual([])
  return { said, miss }
}

describe('lengths', () => {
  it('a reel is exactly as long as asked, for any length', () => {
    for (const seconds of [3, 4.9, 5, 7.5, 8, 10, 15, 30, 61.3]) {
      const p = reel()
      expect(settleLength(p, sec(seconds), assets)).toBe(true)
      expect(reelLength(p), `${seconds} s`).toBe(sec(seconds))
      expect(ids(p)).toHaveLength(6)
    }
  })

  it('clips with a length of their own keep it while the rest make room', () => {
    const p = reel()
    run(p, [{ do: 'clip_length', clips: [-1], value: 3 }], { seconds: 8, atMost: false })
    expect(reelLength(p)).toBe(sec(8))
    expect(lengths(p).at(-1)).toBe(3)
    expect(Math.max(...lengths(p).slice(0, 5))).toBeLessThan(1.5)
  })

  it('"under" leaves a shorter reel alone; footage that runs out is said', () => {
    const p = reel()
    expect(run(p, [], { seconds: 20, atMost: true }).miss).toBeUndefined()
    expect(reelLength(p)).toBe(sec(12))
    const v = reel([video])
    expect(run(v, [], { seconds: 40, atMost: false }).miss).toMatch(/all the footage/)
  })
})

describe('steps', () => {
  it('names clips by their place when it was asked, whatever moved before', () => {
    const p = reel()
    run(p, [
      { do: 'remove', clips: [2] },
      { do: 'clip_length', clips: [3], value: 1 },
      { do: 'move', clips: [-1], value: 1 },
    ])
    expect(ids(p)).toEqual(['f', 'a', 'c', 'd', 'e'])
    expect(lengths(p)[2]).toBe(1)
  })

  it('removing, shortening and a text at the end stay on whole microseconds', () => {
    const p = reel()
    const w = { assets, targets: clipTargets(p), pinned: new Set<string>() }
    runStep(p, { do: 'remove', clips: [2] }, w)
    meetGoal(p, { seconds: 8, atMost: false }, assets)
    runStep(p, { do: 'add_text', text: 'the end', place: 'end' }, w)
    expect(validateProject(p)).toEqual([])
    const text = p.tracks.flatMap((t) => t.clips).find((c) => c.type === 'text')!
    expect(text.start + text.duration).toBe(sec(8))
    expect(Number.isInteger(text.start)).toBe(true)
  })

  it('photos twice as fast are on screen half as long', () => {
    const p = reel()
    const { said } = run(p, [{ do: 'speed', value: 2 }])
    expect(lengths(p)).toEqual([1, 1, 1, 1, 1, 1])
    expect(said[0]).toMatch(/shorter on screen/)
  })

  it('refuses what would empty the reel and clips it does not have', () => {
    expect(() => run(reel(), [{ do: 'remove', clips: [1, 2, 3, 4, 5, 6] }])).toThrow(/empty/)
    expect(() => run(reel(), [{ do: 'remove', clips: [9] }])).toThrow(/clip|photo/i)
  })

  it('changes only the text it names', () => {
    const p = reel()
    insertTextClip(p, { text: 'hello', at: 0, duration: sec(2) })
    insertTextClip(p, { text: 'the end', at: sec(10), duration: sec(2) })
    run(p, [{ do: 'style_text', match: 'end', color: 'yellow', place: 'top', value: 130 }])
    const [a, b] = p.tracks.flatMap((t) => t.clips).filter((c) => c.type === 'text')
    expect(a!.style.color).not.toBe(b!.style.color)
    expect(b!.style.fontSize).toBeGreaterThan(a!.style.fontSize)
  })
})

describe('plans', () => {
  it('drops steps that do not exist and keeps the last length', () => {
    expect(readSteps([{ do: 'explode' }, { do: 'shuffle' }, 'x'])).toEqual([{ do: 'shuffle' }])
    expect(
      planIntents([
        { do: 'length', value: 10 },
        { do: 'length', value: 6, text: 'under' },
      ]),
    ).toEqual([{ kind: 'fit', seconds: 6, atMost: true }])
  })

  it('reads near misses as meant: warm look, yellow captions, a text styled twice', () => {
    expect(planIntents([{ do: 'look', text: 'warm' }])).toEqual([
      { kind: 'do', step: { do: 'adjust', text: 'warmth', value: 25 } },
    ])
    expect(planIntents([{ do: 'captions', text: 'yellow', place: 'bottom' }])).toEqual([
      { kind: 'edit', action: { op: 'captions' } },
      { kind: 'do', step: { do: 'style_captions', color: 'yellow', place: 'bottom' } },
    ])
    expect(
      planIntents([
        { do: 'style_text', match: 'hi', color: 'yellow' },
        { do: 'style_text', match: 'hi', color: 'white', place: 'top' },
      ]),
    ).toEqual([
      { kind: 'do', step: { do: 'style_text', match: 'hi', color: 'yellow', place: 'top' } },
    ])
  })

  it('only short requests with one meaning skip the model', () => {
    const plain = (t: string) => isPlainAsk(t, parseChatRequest(t))
    for (const t of ['make it 10 seconds', '10s', 'undo', 'brighter', 'add captions'])
      expect(plain(t)).toBe(true)
    for (const t of [
      'make it 10 seconds and brighter',
      'make the first photo 3 seconds',
      'undo the length change but keep the text',
      'make it 10 seconds but keep every photo',
    ])
      expect(plain(t)).toBe(false)
  })

  it('tells the model about every clip, the song and the words on the reel', () => {
    const p = reel()
    insertTextClip(p, { text: 'hello', at: 0, duration: sec(2) })
    const text = describeReel(p, assets)
    expect(text).toContain('6 clips')
    expect(text).toContain('6. photo')
    expect(text).toContain('"hello"')
    expect(text).toContain('Song: none')
  })
})

describe('slips of the model', () => {
  const steps = (list: EditStep[], request: string) =>
    planIntents(list, request, { seconds: 12.6, clips: [2.5, 1.2, 2.7, 2.6, 2.5, 1.3] }).map((i) =>
      i.kind === 'do' ? i.step : i.kind === 'fit' ? { length: i.seconds } : i,
    )

  it('a total planned as a cut is the length asked for', () => {
    expect(
      steps(
        [{ do: 'reverse_order' }, { do: 'cut_end', value: 3.61 }],
        'start with the last photo and end on the first, total 9 sec',
      ),
    ).toEqual([{ do: 'reverse_order' }, { length: 9 }])
    expect(
      steps(
        [
          { do: 'cut_start', value: 3.6 },
          { do: 'cut_end', value: 3.6 },
          { do: 'length', value: 9 },
        ],
        'put the first one last, total 9 sec',
      ),
    ).toEqual([{ length: 9 }])
  })

  it('a range that fills a total meets the total', () => {
    expect(
      steps(
        [
          { do: 'keep', clips: [2, 3, 4] },
          { do: 'clip_length', clips: [2, 3, 4], value: 2 },
        ],
        'only use photos 2 to 4 and make them fill 6 seconds equally',
      ).at(-1),
    ).toEqual({ length: 6 })
  })

  it('equal lengths in a total are shares of it', () => {
    const plan: EditStep[] = [
      { do: 'keep', clips: [2, 3, 4] },
      { do: 'length', value: 6, text: 'exact' },
      { do: 'clip_length', clips: [2, 3, 4], value: 0 },
    ]
    expect(
      planIntents(plan, 'only use photos 2 to 4 and make them fill 6 seconds equally'),
    ).toContainEqual({ kind: 'do', step: { do: 'clip_length', clips: [2, 3, 4], value: 2 } })
  })

  it('shots stay in their order unless the request is about it', () => {
    const plan: EditStep[] = [
      { do: 'remove', clips: [2] },
      { do: 'move', clips: [12], value: 2 },
      { do: 'clip_length', clips: [12], value: 3 },
    ]
    const moves = (ask: string) =>
      planIntents(plan, ask).filter((i) => i.kind === 'do' && i.step.do === 'move').length
    expect(
      moves(
        'the 1st and 2nd photo look the same so drop one of them, and give the last photo 3 seconds because its the best one',
      ),
    ).toBe(0)
    for (const ask of [
      'remove photo 2 and put the last photo second',
      'drop 2, then bring the last one to the front',
      'remove 2 and start with the last photo',
      'remove 2 and make the last photo second',
    ])
      expect([ask, moves(ask)]).toEqual([ask, 1])
  })

  it('"captions on" is never a text that says captions', () => {
    expect(
      planIntents(
        [{ do: 'add_text', text: 'captions', place: 'bottom' }],
        'cut all the dead air, captions on',
      )[0],
    ).toEqual({ kind: 'edit', action: { op: 'captions' } })
  })

  it('what is said, typed out as texts, is the captions; words they gave stay a text', () => {
    const plan = (ask: string, ...texts: string[]) =>
      planIntents(
        texts.map((text): EditStep => ({ do: 'add_text', text })),
        ask,
      ).map((i) => (i.kind === 'do' ? i.step.text : i.kind === 'edit' ? i.action.op : i.kind))
    expect(plan('cut the dead air, captions on', 'Most people use', 'boiling water')).toEqual([
      'captions',
    ])
    expect(plan('add captions and a title saying Coffee 101', 'Coffee 101', 'Most people')).toEqual(
      ['Coffee 101', 'captions'],
    )
    expect(plan('no captions, just a title about coffee', 'Better coffee')).toEqual([
      'Better coffee',
    ])
  })

  it('a number after a length corrects the length', () => {
    const last = [{ kind: 'fit' as const, seconds: 10 }]
    for (const t of ['hmm no actually 6', 'no, 6s', '6 instead', 'i meant 6 seconds please'])
      expect(correctedLength(t, last)).toBe(6)
    expect(correctedLength('clip 6', last)).toBeUndefined()
    expect(correctedLength('remove 6', last)).toBeUndefined()
    expect(correctedLength('6', [{ kind: 'look', look: 'cinematic', amount: 1 } as never])).toBe(
      undefined,
    )
  })

  it('a cut they asked for stays a cut', () => {
    for (const t of ['take 2 seconds off the end', 'the ending drags, 2 seconds less'])
      expect(steps([{ do: 'cut_end', value: 2 }], t)).toEqual([
        { kind: 'cutEdge', edge: 'end', seconds: 2 },
      ])
  })

  it('warmer is warmth, unless other settings were asked for too', () => {
    const plan: EditStep[] = [
      { do: 'adjust', text: 'brightness', value: 10 },
      { do: 'adjust', text: 'saturation', value: 25 },
    ]
    expect(JSON.stringify(steps(plan, 'warmer colours'))).toMatch(/"warmth"/)
    expect(JSON.stringify(steps(plan, 'warmer colours'))).not.toMatch(/saturation|brightness/)
    expect(JSON.stringify(steps(plan, 'warmer and brighter'))).toMatch(/brightness.*warmth/)
    expect(JSON.stringify(steps(plan, 'brighter and vivid'))).not.toMatch(/warmth/)
  })

  it('twice as long goes by the clip itself', () => {
    const at = (value: number, request: string) =>
      steps([{ do: 'clip_length', clips: [3], value }], request)[0]
    expect(at(4.2, 'mkae the 3rd one twise as long')).toMatchObject({ value: 5.4 })
    expect(at(1.1, 'half as long, the third')).toMatchObject({ value: 1.35 })
    expect(at(4.2, 'twice as long as the others')).toMatchObject({ value: 4.2 })
    expect(at(1, 'photo 3 one second, double check it')).toMatchObject({ value: 1 })
  })

  it('subtitles planned as an empty text are captions, and pauses are cut once', () => {
    const out = planIntents(
      [
        { do: 'silences', text: 'natural' },
        { do: 'silences', text: 'tight' },
        { do: 'add_text', color: 'yellow', place: 'bottom' },
      ],
      'cut the pauses, yellow subtitles at the bottom',
    )
    expect(out).toHaveLength(
      planIntents([{ do: 'silences', text: 'natural' }]).length +
        planIntents([{ do: 'captions', color: 'yellow', place: 'bottom' }]).length,
    )
    expect(JSON.stringify(out)).not.toContain('add_text')
  })
})
