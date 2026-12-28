// The stock photos at the size a phone takes them, for timing a save: node large.mjs <dir>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const dir = process.argv[2]
fs.mkdirSync(`${dir}/large`, { recursive: true })
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.jpg') || f.startsWith('big-') || fs.existsSync(`${dir}/large/${f}`)) continue
  const s = "scale='if(gt(iw,ih),4032,-2)':'if(gt(iw,ih),-2,4032)':flags=bicubic"
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${dir}/${f}`, '-vf', s, '-q:v', '3', `${dir}/large/${f}`])
}
