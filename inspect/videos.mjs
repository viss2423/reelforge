// Short free videos, turned into what a phone sends (H.264, at most 10 s): node videos.mjs <dir>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const dir = process.argv[2]
fs.mkdirSync(dir, { recursive: true })
const at = 'https://upload.wikimedia.org/wikipedia/commons/'
/** All from Wikimedia Commons. */
const VIDEOS = [
  // Waterfall on Nimrod Stream, David Nind, CC0. Upright.
  [
    'up-water',
    'transcoded/9/9f/Mt_Nimrod_Scenic_Reserve_-_Waterfall_on_Nimrod_Stream_%28video%29.webm/Mt_Nimrod_Scenic_Reserve_-_Waterfall_on_Nimrod_Stream_%28video%29.webm.1080p.vp9.webm',
    0,
  ],
  // Steens Mountain, East Side (two of them), Bureau of Land Management, public domain.
  [
    'wide-hills',
    'transcoded/c/c1/Steens_Mountain%2C_East_Side_%2833900331335%29.webm/Steens_Mountain%2C_East_Side_%2833900331335%29.webm.1080p.vp9.webm',
    0,
  ],
  [
    'wide-valley',
    'transcoded/e/ed/Steens_Mountain%2C_East_Side_%2833056947434%29.webm/Steens_Mountain%2C_East_Side_%2833056947434%29.webm.1080p.vp9.webm',
    6,
  ],
  // Mountain Biking at Blackrock, Bureau of Land Management, public domain. People, quick.
  [
    'wide-bikes',
    'transcoded/e/e4/Mountain_Biking_at_Blackrock_%2838961194410%29.webm/Mountain_Biking_at_Blackrock_%2838961194410%29.webm.480p.vp9.webm',
    5,
  ],
]
for (const [name, url, from] of VIDEOS) {
  const to = `${dir}/${name}.mp4`
  if (fs.existsSync(to)) continue
  const r = await fetch(at + url, {
    headers: {
      'user-agent': 'ReelForge/0.1 (+https://github.com/viss2423/reelforge; self-hosted editor)',
    },
  })
  if (!r.ok) throw new Error(`${name} ${r.status}`)
  fs.writeFileSync(`${dir}/${name}.webm`, Buffer.from(await r.arrayBuffer()))
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-ss',
    String(from),
    '-t',
    '10',
    '-i',
    `${dir}/${name}.webm`,
    '-c:v',
    'libx264',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    to,
  ])
  fs.rmSync(`${dir}/${name}.webm`)
  console.log(name, fs.statSync(to).size)
}
