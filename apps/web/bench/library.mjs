/**
 * Fills a data folder with the library of somebody who has used the app for a year, without
 * uploading it: `node bench/library.mjs --data <folder>` before the test server starts there
 * (an empty folder: the script refuses one that has a database). The pictures are the few that
 * --media points at, hard-linked; what the host found out about them has realistic sizes.
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  createProject,
  insertAudioClip,
  insertMediaClip,
  insertTextClip,
  newId,
  PICTURE_MOODS,
  PICTURE_OCCASIONS,
  READ_VERSION,
} from '../../../packages/core/src/index.ts'
import { SqliteStore } from '../../server/src/db/store.ts'

const { values: o } = parseArgs({
  options: {
    data: { type: 'string' },
    media: { type: 'string', default: '' },
    photos: { type: 'string', default: '700' },
    videos: { type: 'string', default: '80' },
    songs: { type: 'string', default: '140' },
    projects: { type: 'string', default: '120' },
    jobs: { type: 'string', default: '900' },
  },
})
if (!o.data) throw new Error('--data <empty folder>')
const file = path.join(o.data, 'reelforge.sqlite')
if (existsSync(file)) throw new Error(`${file} exists already`)
mkdirSync(path.join(o.data, 'media'), { recursive: true })
mkdirSync(path.join(o.data, 'covers'), { recursive: true })

/** Always the same library. */
let state = 7
const rnd = () => {
  state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
  return state / 2_147_483_648
}
const r3 = () => Math.round(rnd() * 1000) / 1000
const pick = (list) => list[Math.floor(rnd() * list.length)]
const hex = () =>
  `#${Math.floor(rnd() * 0xffffff)
    .toString(16)
    .padStart(6, '0')}`
const print = () => Buffer.from(Array.from({ length: 128 }, () => rnd() * 256)).toString('base64')
const SECOND = 1_000_000
const start = Date.now() - 300 * 24 * 3_600_000
const at = (i, n) => new Date(start + ((Date.now() - 3_600_000 - start) * i) / n).toISOString()

const read = () => ({
  v: READ_VERSION,
  seen: true,
  palette: [1, 2, 3, 4].map(() => ({ hex: hex(), share: r3() })),
  warmth: r3(),
  contrast: r3(),
  brightness: r3(),
  colour: r3(),
  light: 'day',
  shot: 'wide',
  subject: { x: r3(), y: r3(), w: r3(), h: r3() },
  motion: r3(),
  moods: { [pick(PICTURE_MOODS)]: r3(), [pick(PICTURE_MOODS)]: r3() },
  subjects: ['person', 'mountain', 'lake'],
  occasions: { [pick(PICTURE_OCCASIONS)]: r3() },
  stages: { [pick(PICTURE_OCCASIONS)]: r3() },
  quality: r3(),
  print: print(),
})
const words = (n) =>
  Array.from({ length: n }, (_, i) => ({
    text: pick(['the', 'camera', 'mountain', 'really', 'tomorrow', 'and', 'we', 'started']),
    start: i * 400_000,
    end: i * 400_000 + 350_000,
    confidence: r3(),
    filler: false,
    emphasis: false,
  }))

/** Asset folders to link pictures from: `{ image: [dir], video: [dir] }`. */
const sources = { image: [], video: [] }
if (o.media)
  for (const name of readdirSync(o.media)) {
    const dir = path.join(o.media, name)
    if (existsSync(path.join(dir, 'proxy.mp4'))) sources.video.push(dir)
    // Sounds have a poster too: their wave.
    else if (existsSync(path.join(dir, 'original.jpg'))) sources.image.push(dir)
  }
const link = (from, to) => {
  try {
    linkSync(from, to)
  } catch {
    copyFileSync(from, to)
  }
}
const linkFiles = (kind, id) => {
  const from = sources[kind]?.length ? pick(sources[kind]) : undefined
  if (!from) return
  const to = path.join(o.data, 'media', id)
  mkdirSync(to)
  for (const name of readdirSync(from)) link(path.join(from, name), path.join(to, name))
}

const store = new SqliteStore(file)
const [photos, videos, songs, projects, jobs] = [
  o.photos,
  o.videos,
  o.songs,
  o.projects,
  o.jobs,
].map(Number)
const pictures = []
const music = []
store.transaction(() => {
  for (let i = 0; i < photos; i++) {
    const asset = {
      id: newId('a'),
      kind: 'image',
      name: `IMG_${1000 + i}.jpg`,
      size: 5_000_000,
      mime: 'image/jpeg',
      createdAt: at(i, photos),
      taken: at(i, photos).slice(0, 19),
      width: 3024,
      height: 4032,
      hasAudio: false,
      hasVideo: false,
      proxy: 'not-needed',
      thumbnails: 'ready',
      waveform: 'not-needed',
      subject: {
        ...{ x: r3(), y: r3(), w: r3(), h: r3(), fx: r3(), fy: r3() },
        source: 'face',
        faces: 1,
        confidence: r3(),
        labels: ['person', 'dog'],
      },
      sceneHint: 'landscape',
      read: read(),
      fingerprint: newId('f').padEnd(64, '0'),
    }
    store.putAsset(asset)
    linkFiles('image', asset.id)
    pictures.push(asset)
  }
  for (let i = 0; i < videos; i++) {
    const duration = Math.round(8 + rnd() * 40) * SECOND
    const asset = {
      id: newId('a'),
      kind: 'video',
      name: `IMG_${3000 + i}.mov`,
      size: 80_000_000,
      mime: 'video/quicktime',
      createdAt: at(i, videos),
      duration,
      width: 1080,
      height: 1920,
      fps: 30,
      hasAudio: true,
      hasVideo: true,
      videoCodec: 'hevc',
      audioCodec: 'aac',
      proxy: 'ready',
      thumbnails: 'ready',
      waveform: 'ready',
      ...(i % 4 === 0 ? { transcript: words(150) } : {}),
      scenes: [2 * SECOND, 5 * SECOND],
      sceneHint: 'city',
      read: read(),
      film: {
        v: 1,
        parts: Array.from({ length: 6 }, (_, k) => ({
          start: k * SECOND,
          end: (k + 1) * SECOND,
          take: 0,
          score: r3(),
          read: read(),
        })),
        bad: [],
      },
      fingerprint: newId('f').padEnd(64, '0'),
    }
    store.putAsset(asset)
    linkFiles('video', asset.id)
    pictures.push(asset)
  }
  for (let i = 0; i < songs; i++) {
    const beats = Array.from({ length: 420 }, (_, k) => Math.round(k * 480_000 + rnd() * 9_000))
    const asset = {
      id: newId('a'),
      kind: 'audio',
      name: `Song ${i}.mp3`,
      size: 6_000_000,
      mime: 'audio/mpeg',
      createdAt: at(i, songs),
      duration: 200 * SECOND,
      hasAudio: true,
      hasVideo: false,
      audioCodec: 'mp3',
      proxy: 'ready',
      thumbnails: 'ready',
      waveform: 'ready',
      beats,
      downbeats: beats.filter((_, k) => k % 4 === 0),
      music: {
        source: 'openverse',
        trackId: `openverse:${newId('t')}`,
        title: `Song ${i}`,
        artist: 'Somebody',
        licence: { code: 'by', name: 'CC BY 4.0', attributionRequired: true },
        attribution: `Song ${i} by Somebody, CC BY 4.0`,
        bpm: 125,
        energy: r3(),
        section: { start: 40 * SECOND, end: 70 * SECOND },
      },
    }
    store.putAsset(asset)
    music.push(asset)
  }
})
const ids = []
for (let i = 0; i < projects; i++) {
  const project = createProject({ name: `Reel ${i + 1}` })
  const main = project.tracks.find((t) => t.kind === 'main')
  const n = 8 + Math.floor(rnd() * 16)
  for (let k = 0; k < n; k++) insertMediaClip(project, { trackId: main.id, asset: pick(pictures) })
  insertAudioClip(project, { asset: pick(music), at: 0 })
  for (let k = 0; k < 4; k++)
    insertTextClip(project, { text: `A line ${k + 1}`, at: k * 3 * SECOND })
  project.createdAt = project.updatedAt = at(i, projects)
  store.saveProject(project, 0)
  ids.push(project.id)
  const poster = sources.image.length ? path.join(pick(sources.image), 'poster.jpg') : undefined
  if (poster && i % 2) link(poster, path.join(o.data, 'covers', `${project.id}.thumb.jpg`))
}
// A week of work: what every new photo and clip went through, edits, exports.
const week = Date.now() - 6 * 24 * 3_600_000
store.transaction(() => {
  for (let i = 0; i < jobs; i++) {
    const kind =
      i % 45 === 0
        ? 'export'
        : i % 30 === 0
          ? 'transcribe'
          : pick(['probe', 'thumbnails', 'thumbnails', 'head', 'matte', 'waveform', 'beats'])
    const time = new Date(week + ((Date.now() - 600_000 - week) * i) / jobs).toISOString()
    store.insertJob(
      {
        id: newId('j'),
        kind,
        status: 'done',
        progress: 1,
        ...(kind === 'export' ? { projectId: pick(ids) } : { assetId: pick(pictures).id }),
        createdAt: time,
        startedAt: time,
        finishedAt: time,
        result:
          kind === 'transcribe'
            ? { language: 'en', words: words(150) }
            : kind === 'export'
              ? { size: 30_000_000, width: 1080, height: 1920, duration: 15 * SECOND }
              : { width: 3024, height: 4032, codec: 'mjpeg', streams: 1 },
      },
      {},
      50,
    )
  }
})
store.close()
console.log(`${photos} photos, ${videos} videos, ${songs} songs, ${projects} reels, ${jobs} jobs`)
