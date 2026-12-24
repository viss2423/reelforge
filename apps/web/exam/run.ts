/**
 * Runs the chat exam (cases.ts) in the real app against a running server: a phone-sized
 * browser, the real chat, the real models. Every case gets its own copy of the reel.
 *
 *   BASE=https://localhost:19443 CODE=246810 PHOTOS=<id> RAW=<id> TALK=<id> \
 *     node exam/run.ts [group or id regex]
 *
 * PHOTOS: a finished photo reel with a song and a text; RAW: the same photos, unedited;
 * TALK: a reel of talking clips (seed.ts makes all three). REPEAT: rounds. VERBOSE=1: every
 * turn. OUT: log file. SET: exam (default), phone, or heldout, which prints only its score
 * unless DETAILS=1.
 * Never point it at the server you use: it makes and deletes projects.
 */
import { writeFileSync } from 'node:fs'
import { chromium, devices } from '@playwright/test'
import { reelLength, type Project } from '@reelforge/core'
import { CASES, type ExamCase, type Reel, type Turn } from './cases.ts'
import { HELDOUT } from './heldout.ts'
import { PHONE } from './phone.ts'

const env = process.env
const filter = process.argv[2]
const label = env.LABEL ?? 'exam'

const browser = await chromium.launch()
const ctx = await browser.newContext({
  ...devices['Pixel 9'],
  ignoreHTTPSErrors: true,
  baseURL: env.BASE ?? 'https://localhost:19443',
  serviceWorkers: 'block',
})
const page = await ctx.newPage()
const crashes = new Set<string>()
page.on('pageerror', (e) => crashes.add(e.message.slice(0, 200)))
const pair = await page.request.post('/api/pair', {
  data: { code: env.CODE ?? '246810', deviceName: 'exam' },
})
const session = (await pair.json()) as { token: string; deviceId: string }
await page.addInitScript((s) => {
  localStorage.setItem('rf.token', s.token)
  localStorage.setItem('rf.deviceId', s.deviceId)
  localStorage.setItem('rf.editorMode', 'ai')
}, session)

const load = async (id: string): Promise<Project> =>
  (await (await page.request.get(`/api/projects/${id}`)).json()) as Project

const view = (p: Project): Reel => {
  const clips = (kind: string) => p.tracks.filter((t) => t.kind === kind).flatMap((t) => t.clips)
  const all = p.tracks.flatMap((t) => t.clips)
  const music = clips('audio').find((c) => c.type === 'audio' && c.role === 'music')
  return {
    seconds: reelLength(p) / 1e6,
    shots: clips('main').flatMap((c) =>
      c.type === 'video' || c.type === 'image'
        ? [
            {
              id: c.id,
              asset: c.assetId,
              seconds: c.duration / 1e6,
              speed: c.speed,
              volume: c.audio.muted ? 0 : c.audio.volume,
              background: c.background?.mode ?? 'keep',
              filter: c.filter?.ref ?? '',
              brightness: c.adjustments.brightness + c.adjustments.exposure,
              saturation: c.adjustments.saturation,
              temperature: c.adjustments.temperature,
              effects: c.effects.length,
              transition: c.transitionIn?.type ?? '',
              zoom: c.autoMotion !== 'none' || c.transform.scale.keyframes.length > 1,
            },
          ]
        : [],
    ),
    ...(music?.type === 'audio'
      ? {
          music: {
            asset: music.assetId,
            volume: music.audio.muted ? 0 : music.audio.volume,
            in: music.in / 1e6,
            title: music.name ?? music.assetId,
            end: (music.start + music.duration) / 1e6,
          },
        }
      : {}),
    texts: all
      .flatMap((c) =>
        c.type === 'text'
          ? [
              {
                text: c.text,
                start: c.start / 1e6,
                end: (c.start + c.duration) / 1e6,
                y: c.transform.y.value,
                size: c.style.fontSize * c.transform.scale.value,
                color: c.style.color,
              },
            ]
          : [],
      )
      .toSorted((a, b) => a.start - b.start),
    ...(p.captions?.words.length
      ? {
          captions: {
            words: p.captions.words.length,
            size: p.captions.style.base.fontSize,
            color: p.captions.style.base.color,
            active: p.captions.style.activeColor,
            y: p.captions.style.y,
          },
        }
      : {}),
    bars: p.settings.letterbox !== undefined,
    project: p,
  }
}

const brief = (r: Reel) => {
  const shots = r.shots.map((s) => s.seconds.toFixed(1)).join(' ')
  const song = r.music ? `${r.music.title.slice(0, 24)} @${r.music.volume.toFixed(2)}` : 'none'
  const texts = r.texts.map((t) => `"${t.text}" ${t.start.toFixed(1)}-${t.end.toFixed(1)}`)
  return `${r.seconds.toFixed(2)} s [${shots}] song: ${song}; texts: ${texts.join(', ') || 'none'}${r.captions ? `; ${r.captions.words} caption words` : ''}`
}

const copyOf = async (from: string): Promise<string> => {
  const res = await page.request.post(`/api/projects/${from}/duplicate`, { data: {} })
  if (!res.ok()) throw new Error(`duplicate: ${res.status()} ${await res.text()}`)
  return ((await res.json()) as { id: string }).id
}

const appears = (w: Promise<unknown>): Promise<boolean> =>
  w.then(
    () => true,
    () => false,
  )

/** Opens the reel and its chat, whichever way this build opens it. */
const openChat = async (id: string) => {
  await page.goto(`/p/${id}`)
  await page.getByTestId('editor').waitFor()
  const chat = page.getByTestId('reel-chat')
  if (await appears(chat.waitFor({ timeout: 2500 }))) return
  await page.getByRole('toolbar', { name: 'Tools' }).locator('[data-tool="ai"]').click()
  const expand = page.getByTestId('ask-open-chat')
  if (await appears(expand.waitFor({ timeout: 2500 }))) await expand.click()
  await chat.waitFor()
}

/** The saved reel once it stops changing (the app saves a moment after an edit). */
const settled = async (id: string): Promise<Project> => {
  let p = await load(id)
  for (let k = 0, quiet = 0; k < 20 && quiet < 3; k++) {
    await page.waitForTimeout(500)
    const next = await load(id)
    quiet = next.revision === p.revision ? quiet + 1 : 0
    p = next
  }
  return p
}

/** What the planner wrote for the turn in progress, read off the job events. */
let plans: string[] = []
page.on('websocket', (ws) =>
  ws.on('framereceived', ({ payload }) => {
    const text = String(payload)
    const at = text.indexOf('"think"')
    if (at >= 0 && !plans.includes(text.slice(at, at + 1500))) plans.push(text.slice(at, at + 1500))
  }),
)

const run = async (c: ExamCase) => {
  plans = []
  const from = env[c.reel.toUpperCase()]
  if (!from) throw new Error(`set ${c.reel.toUpperCase()}=<project id>`)
  const id = await copyOf(from)
  try {
    await openChat(id)
    const turns: Turn[] = []
    const times: number[] = []
    let before = view(await load(id))
    for (const ask of c.asks) {
      const replies = page.getByTestId('chat-reply')
      const n = await replies.count()
      const t = Date.now()
      await page.getByTestId('chat-input').fill(ask)
      await page.getByTestId('chat-send').click()
      await page.waitForFunction(
        (k) =>
          document.querySelectorAll('[data-testid=chat-reply]').length > k &&
          !document.querySelector('[data-testid=chat-busy]'),
        n,
        { timeout: 180_000 },
      )
      times.push((Date.now() - t) / 1000)
      const after = view(await settled(id))
      const reply = (await replies.last().innerText()).replaceAll(/\s*\n+\s*/g, ' / ')
      turns.push({ before, after, reply })
      before = after
    }
    const problems = c.check(turns).filter((x) => typeof x === 'string' && x !== '')
    return { problems, turns, times }
  } finally {
    await page.goto('/').catch(() => undefined)
    await page.request.delete(`/api/projects/${id}`).catch(() => undefined)
  }
}

const SETS = { exam: CASES, phone: PHONE, heldout: HELDOUT }
const set = (env.SET ?? 'exam') as keyof typeof SETS
/** The requests kept aside stay unread while the chat is being tuned. */
const sealed = set === 'heldout' && !env.DETAILS
const picked = SETS[set].filter(
  (c) => !filter || c.group === filter || new RegExp(filter).test(c.id),
)
const log: string[] = []
const say = (s: string, open = !sealed) => {
  if (!open) return
  console.log(s)
  log.push(s)
  if (env.OUT) writeFileSync(env.OUT, log.join('\n'))
}
const score: Record<string, [number, number]> = {}
const all: number[] = []
for (let round = 0; round < Number(env.REPEAT ?? 1); round++)
  for (const c of picked) {
    const s = (score[c.group] ??= [0, 0])
    s[1]++
    try {
      const r = await run(c)
      all.push(...r.times)
      const ok = r.problems.length === 0
      if (ok) s[0]++
      const took = r.times.map((t) => `${t.toFixed(1)}s`).join(' ')
      say(`${ok ? 'PASS' : 'FAIL'} ${c.id} ${took}${ok ? '' : `  x ${r.problems.join('; ')}`}`)
      if (!ok || env.VERBOSE) for (const plan of plans) say(`     plan ${plan}`)
      if (!ok || env.VERBOSE)
        for (const [i, t] of r.turns.entries())
          say(
            `     > ${c.asks[i]!.slice(0, 220)}\n     ${brief(t.before)}\n     ${brief(t.after)}\n     "${t.reply.slice(0, 420)}"`,
          )
    } catch (err) {
      say(`FAIL ${c.id}  x ${String(err).split('\n')[0]!.slice(0, 200)}`)
    }
  }
const sum = (k: 0 | 1) => Object.values(score).reduce((n, s) => n + s[k], 0)
const groups = Object.entries(score).map(([g, [a, b]]) => `${g} ${a}/${b}`)
all.sort((a, b) => a - b)
say(
  `\n${label}: ${sum(0)}/${sum(1)}  ${groups.join(', ')}  median ${all[all.length >> 1]?.toFixed(1)} s, slowest ${all.at(-1)?.toFixed(1)} s`,
  true,
)
if (crashes.size) say(`page errors: ${[...crashes].join(' | ')}`)
await browser.close()
process.exit(sum(0) === sum(1) && !crashes.size ? 0 : 1)
