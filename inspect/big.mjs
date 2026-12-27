// Photos as large as a phone takes them (Wikimedia Commons): node big.mjs <dir>
import fs from 'node:fs'
const dir = process.argv[2]
const at = 'https://upload.wikimedia.org/wikipedia/commons/'
const BIG = {
  // CC0.
  'big-dog': '0/0d/Dog_at_N%C3%B8rre_Vorup%C3%B8r_Strand.jpg',
  'big-corgi':
    '4/4a/Fawn_and_white_Welsh_Corgi_puppy_standing_on_rear_legs_and_sticking_out_the_tongue.jpg',
  'big-bulldog': 'd/d6/French_bulldog_in_life_jacket.jpg',
  'big-pipe': '4/49/Bearded_man_smoking_pipe-3013924.jpg',
  'big-bay': '1/1c/Beach_Montechiaro.jpg',
  // Public domain.
  'big-man': '3/3d/CANADAMIKE.jpg',
  // CC BY 2.0, author on its page at Wikimedia Commons.
  'big-scarf': 'a/a5/A_touareg_at_the_Festival_au_Desert_near_Timbuktu%2C_Mali_2012.jpg',
  // CC BY 4.0, authors on their pages at Wikimedia Commons.
  'big-lake': '2/2e/Early_dawn_on_Cheow_Lan_Lake%2C_Thailand.jpg',
  'big-valley': '7/75/Green_valley_view_point.jpg',
}
for (const [id, url] of Object.entries(BIG)) {
  if (fs.existsSync(`${dir}/${id}.jpg`)) continue
  const r = await fetch(at + url, {
    headers: {
      'user-agent': 'ReelForge/0.1 (+https://github.com/viss2423/reelforge; self-hosted editor)',
    },
  })
  console.log(id, r.status)
  if (r.ok) fs.writeFileSync(`${dir}/${id}.jpg`, Buffer.from(await r.arrayBuffer()))
}
