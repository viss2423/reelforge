/**
 * Fills a fresh test server with what the chat exam needs, all of it generated: six photos, two
 * talking clips (Windows' own voice), a shelf of royalty-free-like songs that are on disk
 * already (so nothing is searched online), and the three reels of the exam.
 *
 *   node exam/seed.ts songs <data dir>                 before the server starts
 *   BASE=https://localhost:9643 node exam/seed.ts reels  prints PHOTOS=… RAW=… TALK=…
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { request } from '@playwright/test'
import {
  insertMusicClip,
  insertTextClip,
  mainTrack,
  type Asset,
  type MediaClip,
  type Project,
} from '@reelforge/core'

const run = promisify(execFile)
const ff = (args: string[]) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args])

/** Title, tags, tempo, loudness: enough of a catalogue for every mood to find its own songs. */
const SONGS: ReadonlyArray<readonly [string, string[], number, number]> = [
  ['Paper Lanterns', ['chill', 'calm', 'mellow', 'ambient'], 84, 0.3],
  ['Slow Tide', ['chill', 'relaxing', 'lounge'], 92, 0.35],
  ['Rooftop Radio', ['lofi', 'beats', 'chillhop', 'hip-hop'], 80, 0.35],
  ['Rainy Window', ['lofi', 'jazzy', 'beats'], 76, 0.3],
  ['Sunny Side', ['upbeat', 'happy', 'pop', 'summer', 'fun'], 118, 0.7],
  ['Lemonade Stand', ['upbeat', 'happy', 'positive', 'summer'], 124, 0.75],
  ['Confetti', ['upbeat', 'party', 'dance', 'fun'], 126, 0.85],
  ['Redline', ['energetic', 'edm', 'electronic', 'workout'], 140, 0.95],
  ['Full Send', ['energetic', 'rock', 'powerful', 'hype'], 150, 0.95],
  ['Last Letter', ['emotional', 'sad', 'piano', 'soft'], 70, 0.25],
  ['Old Photographs', ['emotional', 'piano', 'touching', 'nostalgic'], 74, 0.3],
  ['First Horizon', ['cinematic', 'epic', 'orchestral', 'film'], 96, 0.7],
  ['The Long Road', ['cinematic', 'soundtrack', 'trailer'], 104, 0.75],
  ['Black Glass', ['dark', 'trap', 'tension', 'mysterious'], 90, 0.6],
  ['Candle Two', ['romantic', 'love', 'acoustic', 'warm'], 78, 0.35],
  ['Duck Parade', ['funny', 'quirky', 'playful', 'ukulele'], 112, 0.6],
  ['Next Summit', ['inspiring', 'uplifting', 'motivational', 'hopeful'], 110, 0.65],
  ['Winter Coat', ['calm', 'acoustic', 'warm', 'winter', 'cozy'], 88, 0.35],
]
const SONG_SECONDS = 90

const songs = async (data: string): Promise<void> => {
  await Promise.all(
    SONGS.map(async ([title, tags, bpm, energy], i) => {
      const id = `audius:exam${i}`
      const key = `audius-${createHash('sha1').update(id).digest('hex').slice(0, 16)}`
      const dir = path.join(data, 'music', 'tracks', key)
      mkdirSync(dir, { recursive: true })
      const beat = 60 / bpm
      await ff([
        '-f',
        'lavfi',
        '-i',
        `aevalsrc='${energy}*0.7*sin(2*PI*${180 + i * 20}*t)*exp(-18*mod(t,${beat}))+0.1*sin(2*PI*${90 + i * 6}*t)':s=44100:d=${SONG_SECONDS}`,
        '-c:a',
        'aac',
        path.join(dir, 'audio.m4a'),
      ])
      const beats = Array.from({ length: Math.floor(SONG_SECONDS / beat) }, (_, k) =>
        Math.round(k * beat * 1e6),
      )
      writeFileSync(
        path.join(dir, 'meta.json'),
        JSON.stringify({
          id,
          source: 'audius',
          title,
          artist: 'Exam Band',
          licence: { code: 'cc0', name: 'CC0 1.0', attributionRequired: false },
          duration: SONG_SECONDS * 1e6,
          bpm,
          tags,
          genres: [],
          cached: true,
          analyzed: true,
          audioUrl: 'https://example.com/none.mp3',
          ext: '.m4a',
          lastUsedAt: new Date().toISOString(),
        }),
      )
      const quiet = -30 + energy * 15
      writeFileSync(
        path.join(dir, 'analysis.json'),
        JSON.stringify({
          bpm,
          beats,
          downbeats: beats.filter((_, k) => k % 4 === 0),
          energy,
          envelope: Array.from({ length: SONG_SECONDS * 10 }, (_, k) =>
            k > 300 && k < 600 ? quiet + 8 : quiet,
          ),
          engine: 'neural',
          ms: 1,
        }),
      )
    }),
  )
}

/** Names as they come from somebody who renamed them; what they show is in the name only. */
const PHOTOS: ReadonlyArray<readonly [string, string, number]> = [
  ['friends', 'c0=0xE8A23A:c1=0x8B3A2A', 2.7],
  ['city night', 'c0=0x101A3A:c1=0x5A6AA8', 2.3],
  ['cat', 'c0=0xC9B8A0:c1=0x5A4632', 2.6],
  ['dinner', 'c0=0x7A2F1C:c1=0xE0B070', 2.4],
  ['beach', 'c0=0x3AA8C8:c1=0xF0DCA8', 3.0],
  ['sunset', 'c0=0xF07A30:c1=0x4A2050', 3.0],
]

const SPEECH = [
  `Hello everyone, today I want to show you my little kitchen. <break time="2000ms"/> Um, this is where I make bread every morning. <break time="2200ms"/> The most important thing is, um, to give it time.`,
  `So the price of all this was really small. <break time="1900ms"/> Um, you only need flour, water and salt. <break time="2100ms"/> Thank you for watching and see you soon.`,
]
const TTS = `param([string]$Out,[string]$Ssml)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile($Out)
$s.SpeakSsml([System.IO.File]::ReadAllText($Ssml))
$s.Dispose()
`

const reels = async (): Promise<void> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'reelforge-exam-'))
  const photo = async ([name, colours]: (typeof PHOTOS)[number], i: number) => {
    const file = path.join(dir, `${name}.jpg`)
    await ff([
      '-f',
      'lavfi',
      '-i',
      `gradients=s=1080x1920:${colours}:x0=0:y0=0:x1=900:y1=1920:seed=${i + 1}:d=1,noise=alls=12,drawbox=x=${200 + i * 60}:y=${700 + i * 40}:w=480:h=480:color=white@0.5:t=fill`,
      '-frames:v',
      '1',
      file,
    ])
    return file
  }
  const talk = async (words: string, i: number) => {
    const [ps1, ssml, wav, out] = ['tts.ps1', `s${i}.xml`, `s${i}.wav`, `talk ${i + 1}.mp4`].map(
      (f) => path.join(dir, f),
    ) as [string, string, string, string]
    writeFileSync(ps1, TTS)
    writeFileSync(
      ssml,
      `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">${words}</speak>`,
    )
    await run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ps1,
      '-Out',
      wav,
      '-Ssml',
      ssml,
    ])
    await ff([
      '-f',
      'lavfi',
      '-i',
      `color=c=${i ? '0x445566' : '0x665544'}:size=1080x1920:rate=30`,
      '-i',
      wav,
      '-ar',
      '48000',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      out,
    ])
    return out
  }
  const files = await Promise.all([...PHOTOS.map(photo), ...SPEECH.map(talk)])

  const open = await request.newContext({ ignoreHTTPSErrors: true, baseURL: process.env.BASE! })
  const pair = await open.post('/api/pair', {
    data: { code: process.env.CODE ?? '246810', deviceName: 'exam seed' },
  })
  const { token } = (await pair.json()) as { token: string }
  const http = await request.newContext({
    ignoreHTTPSErrors: true,
    baseURL: process.env.BASE!,
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  })
  const json = async <T>(r: Awaited<ReturnType<typeof http.get>>): Promise<T> => {
    if (!r.ok()) throw new Error(`${r.url()}: ${r.status()} ${await r.text()}`)
    return (await r.json()) as T
  }
  const upload = async (file: string): Promise<Asset> => {
    const body = readFileSync(file)
    const up = await json<{ uploadId: string; chunkSize: number }>(
      await http.post('/api/uploads', {
        data: {
          name: path.basename(file),
          size: body.length,
          mime: file.endsWith('.jpg') ? 'image/jpeg' : 'video/mp4',
        },
      }),
    )
    for (let i = 0; i * up.chunkSize < body.length; i++)
      await json(
        await http.put(`/api/uploads/${up.uploadId}/chunks/${i}`, {
          data: body.subarray(i * up.chunkSize, (i + 1) * up.chunkSize),
          headers: { 'content-type': 'application/octet-stream' },
        }),
      )
    let asset = await json<Asset>(await http.post(`/api/uploads/${up.uploadId}/complete`))
    for (let k = 0; k < 120 && !(asset.width || asset.duration); k++) {
      await new Promise((r) => setTimeout(r, 500))
      asset = await json<Asset>(await http.get(`/api/assets/${asset.id}`))
    }
    return asset
  }
  const assets: Asset[] = []
  for (const f of files) assets.push(await upload(f))
  const project = async (name: string, list: Asset[], edit?: (p: Project) => void) => {
    const p = await json<Project>(
      await http.post('/api/projects', { data: { name, assetIds: list.map((a) => a.id) } }),
    )
    if (edit) {
      edit(p)
      await json(
        await http.put(`/api/projects/${p.id}`, {
          data: { project: p, expectedRevision: p.revision, deviceId: 'exam' },
        }),
      )
    }
    return p.id
  }
  const photos = assets.slice(0, PHOTOS.length)
  const found = await json<{ tracks: { id: string }[] }>(
    await http.post('/api/music/suggest', { data: { vibe: 'Next Summit', fast: true } }),
  )
  const song = await json<{ asset: Asset }>(
    await http.post('/api/music/import', { data: { trackId: found.tracks[0]!.id } }),
  )
  const edited = await project('exam photos', photos, (p) => {
    let at = 0
    for (const [i, c] of (mainTrack(p).clips as MediaClip[]).entries()) {
      c.duration = PHOTOS[i]![2] * 1e6
      c.start = at
      at += c.duration
    }
    // Set by hand: the creator framed the cat themselves, and wrote and coloured the title.
    const cat = mainTrack(p).clips[2] as MediaClip
    cat.transform.scale.value = 1.3
    cat.transform.x.value = 80
    insertTextClip(p, {
      at: 0,
      duration: 3e6,
      text: 'our best summer',
      style: { color: '#7CFFB2', fontSize: 72 },
    })
    insertMusicClip(p, {
      asset: song.asset,
    })
  })
  console.log(`export PHOTOS=${edited}`)
  console.log(`export RAW=${await project('exam raw', photos)}`)
  console.log(`export TALK=${await project('exam talk', assets.slice(PHOTOS.length))}`)
  await Promise.all([open.dispose(), http.dispose()])
}

const [what, where] = process.argv.slice(2)
if (what === 'songs' && where) await songs(where)
else if (what === 'reels') await reels()
else throw new Error('songs <data dir> | reels')
