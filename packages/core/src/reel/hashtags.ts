/**
 * Hashtags for the post: only those that say what is in the reel. They come from what was
 * recognised in the pictures, what went on, and the words the creator wrote. A trending one, or
 * one the language model thought of, is taken when it is about the same things. A few right ones
 * are worth more than many: a reel of which nothing is known gets none.
 */
import type { PictureOccasion, PictureRead } from './read.ts'

/** The most a post gets. */
export const MAX_HASHTAGS = 6
/** Of these, from today's trends. */
const MAX_TRENDING = 2
/** A thing counts when this share of the pictures show it, and two of them when there are a few. */
const SHOWN = 0.25
/** Easily seen in a picture of something else: a party looks like a concert. */
const UNSURE = 0.4
const DOUBTFUL = new Set('dancing crowd stage museum sculpture baby child market garden'.split(' '))
/** Nobody has one of these in a reel about something else. */
const TELLING = new Set(['bride', 'henna', 'dhol', 'oil lamps', 'rangoli'])
const FESTIVE = ['sari', 'henna', 'dhol', 'rangoli']

interface Topic {
  /** What to post it under, best first. */
  tags: readonly string[]
  /** Words that make another hashtag be about it. */
  words: readonly string[]
}

const topic = (tags: string, words: string): Topic => ({
  tags: tags.split(' ').filter(Boolean),
  words: words.split(' ').filter(Boolean),
})

/** What the pictures show (`PictureRead.subjects`). Things that say nothing about a reel are left out. */
const SUBJECTS: Readonly<Record<string, Topic>> = {
  friends: topic('friends', 'friends friendship bestie besties squad'),
  couple: topic('couplegoals', 'couple couples love'),
  child: topic('kids', 'kids children childhood'),
  baby: topic('baby', 'baby babies newborn'),
  bride: topic('wedding bride', 'bride bridal bridetobe wedding weddings'),
  dog: topic('dogsofinstagram doglover', 'dog dogs doggo puppy puppies pup'),
  cat: topic('catsofinstagram catlover', 'cat cats kitten kittens kitty'),
  horse: topic('horses', 'horse horses horseriding equestrian'),
  bird: topic('birds', 'bird birds birdwatching'),
  mountains: topic('mountains', 'mountain mountains alps peak summit'),
  forest: topic('forest', 'forest woods woodland trees'),
  waterfall: topic('waterfall', 'waterfall waterfalls'),
  lake: topic('lake', 'lake lakes lakeside'),
  river: topic('river', 'river riverside'),
  trail: topic('hikingtrail', 'trail trails hiking'),
  beach: topic('beach beachday', 'beach beaches seaside coast'),
  sea: topic('sea', 'sea ocean seaside coast'),
  waves: topic('waves', 'waves surf surfing ocean'),
  boat: topic('boatlife', 'boat boats sailing'),
  pool: topic('pooltime', 'pool poolside swimming'),
  sunset: topic('sunset', 'sunset sunsets goldenhour'),
  snow: topic('snow', 'snow snowy winter ski skiing'),
  flowers: topic('flowers', 'flower flowers floral'),
  garden: topic('garden', 'garden gardens gardening'),
  skyline: topic('skyline', 'skyline cityscape'),
  street: topic('streetphotography', 'streetphotography streetlife'),
  bridge: topic('bridge', 'bridge bridges'),
  neon: topic('neonlights', 'neon neonlights'),
  fireworks: topic('fireworks', 'firework fireworks'),
  car: topic('cars', 'car cars roadtrip'),
  bike: topic('cycling', 'bike bikes cycling bicycle'),
  train: topic('ontherails', 'train trains tram trams railway'),
  plane: topic('aviation', 'plane planes airplane aviation flight'),
  pizza: topic('pizza', 'pizza'),
  burger: topic('burger', 'burger burgers'),
  pasta: topic('pasta', 'pasta'),
  sushi: topic('sushi', 'sushi'),
  soup: topic('soup', 'soup ramen'),
  salad: topic('salad', 'salad salads'),
  meat: topic('grill', 'grill grilled barbecue bbq steak'),
  breakfast: topic('breakfast', 'breakfast brunch'),
  fruit: topic('freshfruit', 'fruit fruits'),
  dessert: topic('dessert', 'dessert desserts sweets'),
  cake: topic('cake', 'cake cakes baking'),
  coffee: topic('coffeetime', 'coffee coffeelover espresso latte cafe'),
  drinks: topic('cocktails', 'cocktail cocktails drinks'),
  kitchen: topic('homecooking', 'cooking homecooking'),
  market: topic('market', 'market markets'),
  stage: topic('livemusic', 'livemusic concert concerts gig'),
  crowd: topic('concert', 'concert concerts festival livemusic'),
  dancing: topic('dancing', 'dance dancing'),
  workout: topic('workout', 'workout workouts gym fitness'),
  museum: topic('museum', 'museum museums'),
  sculpture: topic('sculpture', 'sculpture sculptures'),
  sari: topic('saree', 'saree sari'),
  henna: topic('mehndi', 'henna mehndi mehendi'),
  'oil lamps': topic('diwali', 'diwali deepavali'),
  rangoli: topic('rangoli', 'rangoli diwali'),
  dhol: topic('dhol', 'dhol bhangra'),
}

const OCCASIONS: Readonly<Record<PictureOccasion, Topic>> = {
  wedding: topic('wedding weddingday', 'wedding weddings bride bridal'),
  hike: topic('hiking', 'hiking hike hikes trekking outdoors nature'),
  beach: topic('beachlife', 'beach beaches seaside ocean'),
  food: topic('foodie', 'food foodie foodies foodlover'),
  pets: topic('petsofinstagram', 'pet pets petsofinstagram'),
  city: topic('citylife', 'city citylife cityscape urban'),
  party: topic('party', 'party parties partytime'),
  sport: topic('sports', 'sport sports fitness'),
  family: topic('familytime', 'family familytime'),
}

const INDIAN_WEDDING = topic('indianwedding', 'indianwedding shaadi sangeet')

/** Words creators write that are about no thing in particular. */
const EMPTY = new Set(
  (
    'about after again always because been before best came come could days each even ever every ' +
    'first from good great have here into just know last life like little look made make moment ' +
    'moments more most much need never next night nice once only other over part really reel reels ' +
    'some still such take than that their them then there these they thing things this those time ' +
    'today tomorrow tonight very video wait want week weekend well were what when where which while ' +
    'will with year yesterday your love memories'
  ).split(' '),
)

const squash = (s: string): string =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]/gu, '')

const wordsIn = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Three letters begin a lot of other words ("car" in "carnival"): those must be the whole. */
const isAbout = (tag: string, words: ReadonlySet<string>): boolean => {
  if (words.has(tag)) return true
  for (const w of words) if (w.length > 3 && (tag.startsWith(w) || tag.endsWith(w))) return true
  return false
}

export interface HashtagWish {
  /** What was recognised in the pictures. */
  read?:
    | {
        pictures: readonly { read: Pick<PictureRead, 'subjects'> }[]
        occasion?: PictureOccasion
      }
    | undefined
  /** What the creator wrote or said in the reel: their texts, the captions of their voice. */
  written?: readonly string[] | undefined
  /** Thought of by the language model for this post. */
  suggested?: readonly string[] | undefined
  /** Today's trending ones. */
  trending?: readonly string[] | undefined
}

/** Hashtags that fit the reel, with their "#", best first; none when nothing is known of it. */
export const reelHashtags = (o: HashtagWish): string[] => {
  const pictures = o.read?.pictures ?? []
  const count = new Map<string, number>()
  for (const p of pictures)
    for (const s of new Set(p.read.subjects)) count.set(s, (count.get(s) ?? 0) + 1)
  const enough = (s: string, n: number): boolean =>
    TELLING.has(s) ||
    (n >= Math.min(2, pictures.length / 2) &&
      n >= pictures.length * (DOUBTFUL.has(s) ? UNSURE : SHOWN))
  const shown = [...count]
    .filter(([s, n]) => SUBJECTS[s] && enough(s, n))
    .toSorted((a, b) => +TELLING.has(b[0]) - +TELLING.has(a[0]) || b[1] - a[1])
    .map(([s]) => SUBJECTS[s]!)
  const occasion = o.read?.occasion && OCCASIONS[o.read.occasion]

  // Said by the creator: a thing we know, or a word of their own.
  const said = new Set((o.written ?? []).flatMap(wordsIn))
  const named = [...Object.values(SUBJECTS), ...Object.values(OCCASIONS)].filter((t) =>
    t.words.some((w) => said.has(w)),
  )
  const own = [...said].filter((w) => w.length > 3 && !EMPTY.has(w) && !/^\d+$/.test(w))

  const wedding = o.read?.occasion === 'wedding' || count.has('bride')
  const indian = wedding && FESTIVE.some((s) => count.has(s))
  const topics = [
    ...new Set([
      ...named,
      ...(indian ? [INDIAN_WEDDING] : []),
      ...(occasion ? [occasion] : []),
      ...shown,
    ]),
  ]
  const about = new Set([...topics.flatMap((t) => [...t.words, ...t.tags]), ...own])
  if (!about.size) return []

  const out: string[] = []
  const add = (tags: readonly string[], most = MAX_HASHTAGS): void => {
    let n = 0
    for (const raw of tags) {
      const tag = squash(raw)
      if (n >= most || out.length >= MAX_HASHTAGS) return
      if (tag.length < 3 || out.includes(tag)) continue
      out.push(tag)
      n++
    }
  }
  const fitting = (tags: readonly string[] | undefined) =>
    (tags ?? []).filter((t) => isAbout(squash(t), about))
  // What the reel is about, what is searched for today, then the first word for each other thing
  // and what is left to say about the clearest.
  add(topics.slice(0, 1).flatMap((t) => t.tags.slice(0, 1)))
  add(fitting(o.trending), MAX_TRENDING)
  add(fitting(o.suggested), 3)
  add(topics.flatMap((t) => t.tags.slice(0, 1)))
  add(topics.slice(0, 2).flatMap((t) => t.tags.slice(1)))
  return out.map((t) => `#${t}`)
}
