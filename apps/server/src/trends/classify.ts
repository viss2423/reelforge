/**
 * Is this trend something a creator can make a reel about? Search and news feeds are full of
 * politics, crime, injuries, obituaries, shopping deals and stock prices: real trends, but
 * useless (or tasteless) as reel ideas. This keyword classifier drops them before ranking,
 * and tags what is left with creator niches (fitness, food, travel…) for the personalised
 * feed. Deterministic and cheap: it runs on every 10-minute re-rank, no LLM involved.
 */
import { NICHES, type Niche } from './types.ts'

/** Why a topic is not reel material (first match wins). */
const BLOCK: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'politics',
    /\b(elections?|by-?election|vote[sd]?|voting|voters|ballot|polls? (open|close)|minister|ministers|taoiseach|t[aá]naiste|president(ial)?|senators?|senate|congress(man|woman)?|parliament|d[aá]il|government|governor|mps?|tory|tories|labour party|democrats?|republicans?|gop|white house|downing street|fianna f[aá]il|fine gael|sinn f[eé]in|tariffs?|referendum|impeach(ment)?|legislation|budget 20\d\d|state election|prime minister)\b/,
  ],
  [
    'conflict',
    /\b(war|airstrikes?|strike hits|missiles?|military|troops|gaza|hamas|hezbollah|ceasefire|terror(ism|ist)?|invasion|bombing|hostages?|refugees?)\b/,
  ],
  [
    'crime',
    /\b(killed|murder(ed|er|ers|s)?|mass murderer|serial killer|spree killer|shooting|shooter|shot dead|convicted|executed|execution|criminal|gangster|mobster|allegations?|alleged|detectives?|assault(ed)?|abuse|stabb(ing|ed)|arrested|charged with|court|trial|sentenced|jailed|prison|garda[ií]?|police|manhunt|lawsuit|sued|indicted|fraud)\b/,
  ],
  [
    'tragedy',
    /\b(dies|died|dead at|found dead|death of|obituary|funeral|passed away|fatal|crash victims?|tragedy|earthquake|wildfire|hurricane|tornado)\b/,
  ],
  [
    'injury',
    /\b(injury|injuries|injured|acl|hamstring|ruled out|concussion|out for (the )?season|torn ligament)\b/,
  ],
  [
    'deals',
    /\b(deals?|discounts?|\d+ ?% off|percent off|coupons?|vouchers?|promo codes?|price drops?|cheapest|bargains?|on sale)\b/,
  ],
  [
    'finance',
    /\b(stocks?|share price|shares (rise|fall|jump|slump)|earnings|mortgages?|interest rates?|inflation|ftse|nasdaq|dow jones|s&p 500|ecb|federal reserve|bitcoin price|crypto price)\b/,
  ],
  [
    'weather',
    /\b(weather (warning|alert|forecast)|met [eé]ireann|met office|status (yellow|orange|red)|flood (warning|alert)|weather \w+)\b/,
  ],
  ['lottery', /\b(lotto|lottery|euromillions|powerball|mega millions)\b/],
]

/** Source categories that are never reel material (Bluesky `category`). */
const BLOCKED_CATEGORIES = new Set(['politics', 'news-politics', 'elections', 'crime', 'war'])

/** Sports fixtures ("wales vs japan") are real moments but niche: kept, down-weighted. */
const SPORTS =
  /\b(vs?\.?|versus)\b.+|\b(fc|united|city|rovers|gaa|nfl|nba|nhl|mlb|premier league|champions league|six nations|rugby|hurling|football|soccer|basketball|grand prix|f1|ufc|boxing|cricket|darts|snooker|golf|tennis)\b/

const NICHE_WORDS: Record<Niche, RegExp> = {
  fitness:
    /\b(workout|gym|fitness|training|marathon|running|yoga|pilates|protein|hyrox|squats?|cardio|weight ?loss|crossfit|stretch(ing)?|abs|athletes?)\b/,
  food: /\b(recipes?|food|foodie|cook(ing)?|bak(e|ing)|dinner|lunch|breakfast|brunch|meals?|restaurants?|chefs?|desserts?|pizza|coffee|cocktails?|turkey|snacks?|cake|what i eat|matcha)\b/,
  travel:
    /\b(travel|trips?|flights?|airports?|vacation|itinerary|hotels?|beach(es)?|city break|backpacking|road ?trip|passport|destinations?|cruise|ski(ing)?|airbnb)\b/,
  fashion:
    /\b(outfits?|ootd|fashion|style|styling|dress(es)?|sneakers?|haul|wardrobe|runway|vogue|met gala|streetwear|jackets?|boots|coats?|knitwear|capsule)\b/,
  tech: /\b(tech|iphone|android|pixel \d+|samsung|galaxy|gadgets?|laptops?|apple|google|openai|chatgpt|gemini|nvidia|gpu|smartphones?|app|apps|software|robots?|ai)\b/,
  comedy:
    /\b(funny|comedy|memes?|pranks?|jokes?|skits?|stand-?up|sitcom|comedians?|snl|parody|bloopers?|roast)\b/,
  beauty:
    /\b(makeup|make-up|skincare|beauty|hair(style)?|nails?|lipstick|fragrance|perfume|grwm|lashes|sephora|serum|blush|glow ?up)\b/,
  gaming:
    /\b(games?|gaming|gamers?|playstation|ps5|ps6|xbox|nintendo|switch 2|fortnite|minecraft|gta( vi| 6)?|grand theft auto|esports|twitch|steam|roblox|call of duty|pokemon|pok[eé]mon|zelda|video games?)\b/,
  music:
    /\b(songs?|albums?|single|tour|concerts?|singers?|rappers?|bands?|music|festival|spotify|grammys?|eurovision|lyrics|guitarist|bass guitarist|musicians?|dj|remix)\b/,
  lifestyle:
    /\b(vlog|day in (my|the) life|routines?|home|decor|cozy|cosy|christmas|holidays?|wedding|dating|relationships?|self ?care|morning|productivity|pets?|dogs?|cats?|puppy|family|baby|thanksgiving|halloween|new year|advent|aesthetic|reset|clean(ing)? with me)\b/,
}

/** Bluesky/other source categories → niche. */
const CATEGORY_NICHE: Record<string, Niche> = {
  'video-games': 'gaming',
  gaming: 'gaming',
  music: 'music',
  food: 'food',
  sports: 'fitness',
  'pop-culture': 'lifestyle',
  celebrity: 'lifestyle',
  technology: 'tech',
  tech: 'tech',
}

export interface TopicVerdict {
  /** False when the topic is not reel material (politics, crime, deals…). */
  reelable: boolean
  /** Why it was dropped, or "sports" for a kept but down-weighted fixture. */
  reason?: string
  /** Multiplier for its weight (sports fixtures 0.6, everything else 1). */
  factor: number
  niches: Niche[]
}

const lower = (s: string): string => s.toLowerCase().normalize('NFKC')

/** Why a short text (a hashtag) is not reel material, if it is not. */
export const blockReason = (text: string): string | undefined => {
  const t = lower(text)
  return BLOCK.find(([, re]) => re.test(t))?.[0]
}

/** Niches of any text (topic, song title, hashtag). */
export const nichesOf = (text: string, category?: string): Niche[] => {
  const t = lower(text)
  const out = new Set<Niche>(NICHES.filter((n) => NICHE_WORDS[n].test(t)))
  const fromCat = category ? CATEGORY_NICHE[category.toLowerCase()] : undefined
  if (fromCat) out.add(fromCat)
  return NICHES.filter((n) => out.has(n))
}

/**
 * Classifies a topic from its title, the extra text the source gave (headline snippets) and
 * the source's own category. Headline snippets only count for blocking when the title itself
 * is short (a name), so "taylor swift" is not dropped because one article mentions a court.
 */
export const classifyTopic = (title: string, extra = '', category?: string): TopicVerdict => {
  const t = lower(title)
  const niches = nichesOf(`${title} ${extra}`, category)
  if (category && BLOCKED_CATEGORIES.has(category.toLowerCase()))
    return { reelable: false, reason: category.toLowerCase(), factor: 0, niches }
  const blockText = t.split(' ').length <= 3 && extra ? `${t} ${lower(extra)}` : t
  for (const [reason, re] of BLOCK) {
    // Snippets are noisy: only the strongest reasons count when matched outside the title.
    if (re.test(t) || (blockText !== t && reason !== 'deals' && re.test(lower(extra))))
      return { reelable: false, reason, factor: 0, niches }
  }
  if (SPORTS.test(t)) return { reelable: true, reason: 'sports', factor: 0.6, niches }
  return { reelable: true, factor: 1, niches }
}
