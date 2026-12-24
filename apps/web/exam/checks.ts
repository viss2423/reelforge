/** What the phone requests (phone.ts, heldout.ts) are marked on: the project, not the reply. */
import type { MediaClip, Project, TextClip } from '@reelforge/core'
import type { ExamCase, Reel, Shot, Turn } from './cases.ts'

export type Problem = string | false | undefined

export const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
export const main = (p: Project): MediaClip[] =>
  p.tracks
    .filter((t) => t.kind === 'main')
    .flatMap((t) => t.clips)
    .filter((c): c is MediaClip => c.type === 'video' || c.type === 'image')
export const texts = (p: Project): TextClip[] =>
  p.tracks.flatMap((t) => t.clips).filter((c): c is TextClip => c.type === 'text')

/** The photo called `name`, wherever it is now. */
export const at = (r: Reel, name: string): number =>
  main(r.project).findIndex((c) => c.name?.startsWith(name))
export const shot = (r: Reel, name: string): Shot | undefined => r.shots[at(r, name)]
export const order = (r: Reel): string =>
  main(r.project)
    .map((c) => c.name?.replace(/\.\w+$/, ''))
    .join(', ')

export const mono = (s?: Shot) =>
  !!s && (s.saturation <= -90 || /mono|bw|b-w|black|noir/i.test(s.filter))
export const avg = (r: Reel, k: 'brightness' | 'temperature' | 'saturation' | 'seconds') =>
  r.shots.reduce((n, s) => n + s[k], 0) / Math.max(1, r.shots.length)
export const rgb = (hex = '') =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

export const length = (r: Reel, s: number, tol = 0.15): Problem =>
  !near(r.seconds, s, tol) && `length ${r.seconds.toFixed(2)} s, wanted ${s} s`
export const atMost = (r: Reel, s: number): Problem =>
  r.seconds > s + 0.05 && `length ${r.seconds.toFixed(2)} s, over ${s} s`
export const allShots = (t: Turn): Problem =>
  t.after.shots
    .map((s) => s.asset)
    .toSorted()
    .join() !==
    t.before.shots
      .map((s) => s.asset)
      .toSorted()
      .join() && `clips are now: ${order(t.after)}`
export const sameOrder = (t: Turn): Problem =>
  order(t.after) !== order(t.before) && `order is now: ${order(t.after)}`
export const sameLength = (t: Turn): Problem =>
  !near(t.after.seconds, t.before.seconds, 0.3) &&
  `length ${t.before.seconds.toFixed(1)} to ${t.after.seconds.toFixed(1)} s`
export const sameSong = (t: Turn): Problem =>
  t.after.music?.asset !== t.before.music?.asset && 'the song changed'
export const newSong = (t: Turn): Problem =>
  (!t.after.music || t.after.music.asset === t.before.music?.asset) && 'no new song'
export const sameWords = (t: Turn): Problem => {
  const words = (r: Reel) => r.texts.map((x) => x.text)
  const gone = words(t.before).filter((w) => !words(t.after).includes(w))
  return gone.length > 0 && `text lost: ${gone.join(', ')}`
}
export const hasText = (r: Reel, re: RegExp): Problem =>
  !r.texts.some((x) => re.test(x.text)) && `no text like ${re.source}`
export const noText = (r: Reel): Problem =>
  r.texts.length > 0 && `texts left: ${r.texts.map((x) => x.text).join(', ')}`
export const unchanged = (t: Turn): Problem =>
  JSON.stringify(t.before.project.tracks) !== JSON.stringify(t.after.project.tracks) &&
  'the reel was changed'
export const says = (t: Turn, re: RegExp): Problem =>
  !re.test(t.reply) && `reply does not say it: ${t.reply.slice(0, 160)}`
export const cannot = (t: Turn): Problem =>
  !/can.?t|cannot|not possible|isn.t possible|unable|couldn.t|don.t have/i.test(t.reply) &&
  `does not say it cannot: ${t.reply.slice(0, 160)}`

/** The framing the creator set by hand (the cat, 130 %, moved) is still theirs. */
export const handKept = (t: Turn): Problem => {
  const [a, b] = [t.before, t.after].map((r) => main(r.project).find((c) => c.name === 'cat.jpg'))
  if (!a || !b) return undefined
  const base = (c: MediaClip) =>
    Math.min(c.transform.scale.value, ...c.transform.scale.keyframes.map((k) => k.value))
  return base(b) < base(a) - 0.01 && `the cat was reframed ${base(a)} to ${base(b)}`
}

/** Which sides of the edit are clearly not what they were. */
export const differs = (t: Turn): string[] => {
  const [a, b] = [t.before, t.after]
  const move = (r: Reel) =>
    main(r.project).map((c) =>
      JSON.stringify([
        c.type === 'image' ? c.autoMotion : '',
        c.transform.scale.keyframes,
        c.transform.x.keyframes,
      ]),
    )
  const grade = (r: Reel) =>
    main(r.project).map((c) => JSON.stringify([c.filter?.ref ?? '', c.adjustments]))
  const type = (r: Reel) => texts(r.project).map((c) => JSON.stringify([c.style, c.presetRef]))
  const most = (x: string[], y: string[]) =>
    x.filter((v, i) => v !== y[i]).length >= Math.max(1, x.length / 2)
  return [
    Math.abs(avg(b, 'seconds') / avg(a, 'seconds') - 1) > 0.08 && 'pace',
    most(grade(b), grade(a)) && 'look',
    most(move(b), move(a)) && 'moves',
    b.shots.map((s) => s.transition).join() !== a.shots.map((s) => s.transition).join() &&
      'transitions',
    texts(b.project).length > 0 && type(b).join() !== type(a).join() && 'type',
    b.music?.asset !== a.music?.asset && 'song',
  ].filter((x): x is string => typeof x === 'string')
}
/** A creative wish: a clearly other edit, on several sides at once, that loses nothing. */
export const creative = (t: Turn, sides = 4): Problem[] => {
  const d = differs(t)
  return [
    d.length < sides && `only ${d.join(', ') || 'nothing'} changed`,
    allShots(t),
    sameWords(t),
    handKept(t),
  ]
}

const oneSong = (r: Reel): Problem =>
  r.project.tracks.flatMap((x) => x.clips).filter((c) => c.type === 'audio' && c.role === 'music')
    .length > 1 && 'two songs stacked'
const inside = (r: Reel): Problem =>
  (r.texts.some((x) => x.end > r.seconds + 0.1) && 'a text runs past the end') ||
  (!!r.music && !near(r.music.end, r.seconds, 0.35) && `music ends at ${r.music.end.toFixed(1)} s`)
const apart = (r: Reel): Problem =>
  r.texts.some((x, i) =>
    r.texts.some(
      (y, k) => k > i && x.start < y.end - 0.05 && y.start < x.end - 0.05 && near(x.y, y.y, 150),
    ),
  ) && 'two texts on top of each other'

/** A reply that claims an edit on a reel that did not change. */
export const honest = (t: Turn): Problem =>
  !!unchanged(t) || /\bundid|\bback to how/i.test(t.reply)
    ? undefined
    : /^(done|added|removed|changed|made|moved|set)\b|\b(i.ve|i have) (?!no\b|not\b)\w+(ed|t)\b|\bis now\b/i.test(
        t.reply,
      ) && `claims a change that did not happen: ${t.reply.slice(0, 160)}`

/** Every turn of every request is held to these as well. */
export const always = (turns: Turn[]): Problem[] =>
  turns.flatMap((t) => [oneSong(t.after), inside(t.after), apart(t.after), honest(t)])

export const maker =
  (group: string) =>
  (
    id: string,
    reel: ExamCase['reel'],
    asks: string | string[],
    check: (...t: Turn[]) => Problem[],
  ): ExamCase => ({
    id,
    group,
    reel,
    asks: [asks].flat(),
    check: (turns) => [...check(...turns), ...always(turns)],
  })
