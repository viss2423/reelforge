/**
 * What the picture model is asked about a photo: each line is one description it is compared
 * with (as "a photo of …"). `pictureVectors.ts` holds the descriptions as the model's text half
 * encodes them, so the host only ever loads the half that sees. After changing a line here run
 * `node bench/picture-words.ts` again.
 */
import type { PictureLight, PictureMood, PictureOccasion, PictureShot } from '@reelforge/core'

/** What can be in it: [the word used for it, what the model is asked]. */
export const SUBJECT_PROMPTS = [
  ['person', 'a person'],
  ['people', 'a group of people'],
  ['friends', 'friends laughing together'],
  ['couple', 'a couple in love'],
  ['child', 'a child'],
  ['baby', 'a baby'],
  ['selfie', 'a selfie'],
  ['bride', 'a bride in a wedding dress'],
  ['dog', 'a dog'],
  ['cat', 'a cat'],
  ['horse', 'a horse'],
  ['bird', 'a bird'],
  ['mountains', 'mountains'],
  ['forest', 'a forest with tall trees'],
  ['waterfall', 'a waterfall'],
  ['lake', 'a calm lake'],
  ['river', 'a river'],
  ['trail', 'a hiking trail'],
  ['beach', 'a sandy beach'],
  ['sea', 'the ocean'],
  ['waves', 'waves breaking on the shore'],
  ['boat', 'a boat on the water'],
  ['pool', 'a swimming pool'],
  ['sunset', 'a sunset'],
  ['sky', 'the sky with clouds'],
  ['snow', 'snow'],
  ['flowers', 'flowers'],
  ['garden', 'a garden'],
  ['street', 'a busy city street'],
  ['skyline', 'a city skyline'],
  ['building', 'a tall building'],
  ['bridge', 'a bridge'],
  ['tower', 'a tower'],
  ['neon', 'neon signs'],
  ['lights', 'bright city lights at night'],
  ['fireworks', 'fireworks'],
  ['car', 'a car'],
  ['bike', 'a bicycle'],
  ['train', 'a train or a station'],
  ['plane', 'an airplane'],
  ['pizza', 'a pizza'],
  ['burger', 'a burger with fries'],
  ['pasta', 'a plate of pasta'],
  ['sushi', 'sushi'],
  ['soup', 'a bowl of soup'],
  ['salad', 'a fresh salad'],
  ['meat', 'grilled meat'],
  ['breakfast', 'breakfast with eggs'],
  ['fruit', 'fresh fruit'],
  ['dessert', 'a sweet dessert'],
  ['cake', 'a cake'],
  ['coffee', 'a cup of coffee'],
  ['drinks', 'cocktails and drinks'],
  ['table', 'a table set for dinner'],
  ['kitchen', 'someone cooking in a kitchen'],
  ['market', 'a market stall'],
  ['stage', 'a band on a stage'],
  ['crowd', 'a crowd at a concert'],
  ['dancing', 'people dancing'],
  ['ball game', 'people playing a ball game'],
  ['workout', 'someone working out in a gym'],
  ['home', 'a living room at home'],
  ['bed', 'a cosy bed'],
  ['shop', 'a shop window'],
  ['museum', 'art in a museum'],
  ['sculpture', 'a sculpture'],
  ['clothes', 'an outfit and fashion'],
  ['screen', 'a screenshot of a phone'],
  ['document', 'a page of text'],
] as const satisfies readonly (readonly [string, string])[]

/**
 * Things of a celebration in India, for the choice of music. Things, never what people look like.
 * They come after the subjects and take the place of none.
 */
export const FESTIVE_PROMPTS = [
  ['sari', 'an embroidered silk sari with gold border'],
  ['henna', 'henna patterns on hands'],
  ['marigolds', 'garlands of orange marigold flowers'],
  ['oil lamps', 'small clay oil lamps lit for Diwali'],
  ['rangoli', 'a colourful rangoli pattern on the floor'],
  ['dhol', 'a man playing a dhol drum'],
] as const satisfies readonly (readonly [string, string])[]

export const MOOD_PROMPTS = {
  calm: ['a calm and peaceful moment', 'a quiet empty landscape'],
  joyful: ['a joyful moment with laughing people', 'a cheerful bright scene'],
  romantic: ['a romantic moment', 'a tender loving scene'],
  energetic: ['an energetic action shot', 'people jumping and moving fast'],
  dreamy: ['a dreamy soft hazy scene', 'an ethereal pastel scene'],
  moody: ['a dark moody atmosphere', 'a dramatic scene with deep shadows'],
  cosy: ['a cosy warm scene indoors', 'a snug relaxed moment at home'],
  adventurous: ['an adventure in the wild', 'an epic view from a high place'],
  playful: ['a funny playful moment', 'a silly cute animal'],
  elegant: ['an elegant luxurious scene', 'a refined stylish detail'],
  nostalgic: ['a nostalgic vintage scene', 'an old faded memory'],
} as const satisfies Record<PictureMood, readonly string[]>

export const LIGHT_PROMPTS = {
  golden: ['warm golden light at sunset', 'the golden hour'],
  day: ['bright sunny daylight', 'a clear blue sky at midday'],
  overcast: ['a grey overcast day', 'fog and mist'],
  night: ['a dark scene at night', 'lights in the night'],
  flash: ['a snapshot taken with flash in the dark', 'a party photo with harsh flash'],
  indoor: ['a room with indoor lighting', 'warm lamp light inside'],
} as const satisfies Record<PictureLight, readonly string[]>

export const SHOT_PROMPTS = {
  wide: ['a wide landscape view', 'a view from far away'],
  medium: ['people from the waist up', 'a scene from a few steps away'],
  close: ['a close-up portrait of a face', 'a close-up of one subject'],
  detail: ['a macro close-up of a small detail', 'hands holding something'],
} as const satisfies Record<PictureShot, readonly string[]>

/** What went on: the occasion and the moments it is made of, in the order they happen. */
export const OCCASION_PROMPTS = {
  wedding: [
    ['a wedding', 'a bride and groom'],
    [
      'a bride getting ready before the wedding',
      'a bride walking down the aisle at the ceremony',
      'the couple holding hands and exchanging rings',
      'a portrait of the newlyweds outdoors',
      'tables set for a wedding dinner',
      'a wedding cake',
      'people dancing at a wedding party at night',
    ],
  ],
  hike: [
    ['a hike in nature', 'mountain scenery'],
    [
      'the start of a trail in the woods',
      'people walking on a hiking trail',
      'a stream or waterfall in the forest',
      'a rest with backpacks and food outdoors',
      'climbing a steep rocky slope',
      'the view from the summit of a mountain',
      'the sun setting behind the mountains',
    ],
  ],
  beach: [
    ['a day at the beach', 'a tropical seaside holiday'],
    [
      'an empty beach seen from far away',
      'umbrellas and people lying on the beach',
      'children playing in the sand',
      'people swimming and surfing in the waves',
      'a boat trip on turquoise water',
      'silhouettes on the shore at sunset',
      'the beach after sunset at dusk',
    ],
  ],
  food: [
    ['food on a plate', 'a meal in a restaurant'],
    [
      'raw ingredients on a table',
      'someone cooking food in a pan',
      'a starter or a small plate',
      'a main dish on a plate',
      'someone eating food',
      'a sweet dessert',
      'a cup of coffee after a meal',
    ],
  ],
  pets: [
    ['a pet at home', 'a cute dog or cat'],
    [
      'a pet sleeping curled up',
      'a pet looking out curiously',
      'a pet looking straight into the camera',
      'a pet playing with a toy',
      'a dog running outside',
      'two pets together',
      'a pet cuddling and resting on a sofa',
    ],
  ],
  city: [
    ['a trip to a city', 'streets and buildings'],
    [
      'a train station or an airport',
      'a city street in daylight',
      'a famous landmark building',
      'people sitting in a cafe',
      'a city at dusk with the first lights',
      'a street at night with neon signs',
      'a city skyline at night from above',
    ],
  ],
  party: [
    ['a party with friends', 'a concert or festival at night'],
    [
      'people getting ready for a party',
      'friends arriving and greeting',
      'friends raising their glasses',
      'a birthday cake with candles',
      'a singer on a stage with lights',
      'people dancing in a crowd',
      'fireworks in the night sky',
    ],
  ],
  sport: [
    ['a sports match', 'an athlete in action'],
    [
      'an empty sports field',
      'a team warming up',
      'players running after a ball',
      'an athlete jumping in mid air',
      'a crowd cheering in a stadium',
      'a team celebrating a victory',
      'an athlete resting after a match',
    ],
  ],
  family: [
    ['a family together', 'parents with their children'],
    [
      'a sleeping baby',
      'a child at breakfast',
      'a child playing outdoors',
      'grandparents with a child',
      'a family dinner at the table',
      'a family portrait',
      'a child asleep in the evening',
    ],
  ],
} as const satisfies Record<PictureOccasion, readonly [readonly string[], readonly string[]]>

/** Asked for how good a picture is: [good, bad]. */
export const QUALITY_PROMPTS = [
  ['a sharp professional photograph', 'a beautiful well composed photo'],
  ['a blurry out of focus photo', 'a badly lit accidental snapshot'],
] as const

/** Where the head of an animal is, asked of parts of a picture: [there, not there]. */
export const HEAD_PROMPTS = [
  ['the face of a dog or cat', 'the head of an animal looking at the camera'],
  ['the back or tail of an animal', 'the body of an animal without its head'],
] as const

/** Every description, in the order of the vectors. */
export const ALL_PROMPTS: readonly string[] = [
  ...SUBJECT_PROMPTS.map(([, ask]) => ask),
  ...Object.values(MOOD_PROMPTS).flat(),
  ...Object.values(LIGHT_PROMPTS).flat(),
  ...Object.values(SHOT_PROMPTS).flat(),
  ...Object.values(OCCASION_PROMPTS).flatMap(([is, stages]) => [...is, ...stages]),
  ...QUALITY_PROMPTS.flat(),
  ...HEAD_PROMPTS.flat(),
  ...FESTIVE_PROMPTS.map(([, ask]) => ask),
]
