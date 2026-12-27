// The stock photos (Open Images, CC BY; authors in photos.json): node photos.mjs <dir>
import fs from 'node:fs'
const dir = process.argv[2]
fs.mkdirSync(dir, { recursive: true })
const todo = Object.values(JSON.parse(fs.readFileSync(new URL('./photos.json', import.meta.url))))
  .flat()
  .filter((p) => !fs.existsSync(`${dir}/${p.id}.jpg`))
await Promise.all(
  [1, 2, 3, 4].map(async () => {
    for (let p; (p = todo.shift());)
      try {
        const r = await fetch(
          `https://open-images-dataset.s3.amazonaws.com/validation/${p.id}.jpg`,
          { headers: { 'user-agent': 'photo-test/1.0' } },
        )
        if (!r.ok) throw new Error(String(r.status))
        fs.writeFileSync(`${dir}/${p.id}.jpg`, Buffer.from(await r.arrayBuffer()))
      } catch (e) {
        console.log(p.id, e.message)
      }
  }),
)
console.log('photos', fs.readdirSync(dir).length)
