/**
 * Is this trend something a creator can make a reel about? ReelForge follows what is trending
 * on Instagram Reels, TikTok and X, and X in particular is full of news: deaths, politics,
 * disasters, crime, celebrity gossip and match results. Real trends, but useless (or
 * tasteless) as reel ideas. This keyword classifier drops them before ranking and tags what
 * is left with creator niches (fitness, food, travel…) for the personalised feed.
 * Deterministic and cheap: it runs on every 10-minute re-rank. The daily run adds a second,
 * LLM opinion on what the rules let through (`screen.ts`).
 */
import { NICHES, type Niche } from './types.ts'

/** Why a topic is not reel material (first match wins). */
const BLOCK: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'tragedy',
    /\b(dies|died|has died|dead at|dies aged|found dead|death of|deaths|obituary|obituaries|funeral|memorial (service|held)|vigil|passed away|passes away|rest in (peace|power)|rip|r\.?i\.?p\.?|tributes? (pour|paid|flow)|condolences|mourn(s|ing)?|fatal|fatalities|crash victims?|tragedy|tragic|earthquake|wildfires?|hurricane|tornado|tsunami|floods?|flooding|landslide|explosion|plane crash|car crash|collapse[sd]?|evacuat(e|ed|ion)|death toll|killed in)\b/,
  ],
  [
    'politics',
    /\b(elections?|election results?|by-?election|midterms?|exit polls?|vote[sd]?|voting|voters|ballot|polls? (open|close)|minister|ministers|taoiseach|t[aá]naiste|president(ial)?|senators?|senate|congress(man|woman)?|parliament|d[aá]il|government|governor|mps?|tory|tories|labour party|democrats?|republicans?|gop|white house|downing street|fianna f[aá]il|fine gael|sinn f[eé]in|tariffs?|referendum|impeach(ment)?|legislation|budget 20\d\d|state election|prime minister|chancellor|campaign rally|sanctions|diplomat(s|ic)?|nato|un security council|protests?|protesters)\b/,
  ],
  [
    'conflict',
    /\b(war|airstrikes?|strike hits|missiles?|military|troops|gaza|hamas|hezbollah|ceasefire|terror(ism|ist)?|invasion|bombing|hostages?|refugees?|shelling|drone attack|attack on)\b/,
  ],
  [
    'crime',
    /\b(killed|murder(ed|er|ers|s)?|mass murderer|serial killer|spree killer|shooting|shooter|shot dead|convicted|executed|execution|criminal|gangster|mobster|allegations?|alleged|detectives?|assault(ed)?|abuse|stabb(ing|ed)|arrest(ed)?|charged with|court|trial|verdict|sentenced|jailed|prison|garda[ií]?|police|manhunt|lawsuit|sued|indicted|fraud|scandal|investigation|suspect|missing (woman|man|girl|boy|person))\b/,
  ],
  [
    'celebrity-news',
    /\b(divorce[sd]?|files for divorce|split from|splits from|break ?up with|dating rumou?rs|engaged to|pregnan(t|cy) (news|announcement|rumou?rs)|feud|leaked|lawsuit|rehab|hospitali[sz]ed|health (scare|update)|cancer diagnosis|diagnosed with|retires|retirement|resign(s|ed|ation)?|fired|sacked|steps down|cancell?ed over|apolog(y|i[sz]es))\b/,
  ],
  [
    'injury',
    /\b(injury|injuries|injured|acl|hamstring|ruled out|concussion|out for (the )?season|torn ligament)\b/,
  ],
  [
    'sports-result',
    /\b(\d{1,3} ?[-–:] ?\d{1,3} (win|loss|defeat|victory|draw)|beat[s]? \w+ \d|full[- ]time|final score|match report|player ratings|transfer (news|window|rumou?rs)|sign(s|ed) for|sacked as (manager|coach)|relegat(ed|ion)|standings|league table|title race|fixtures?|kick-?off time|lineups?|vs?\.? .+ (live|score|result|highlights|prediction|odds))\b/,
  ],
  [
    'business-news',
    /\b(layoffs?|lays off|job cuts|bankrupt(cy)?|acquisition|acquires|merger|ipo|recall(s|ed)?|outage|down for users|ceo (says|steps|resigns)|antitrust|data breach|hack(ed|ers)?)\b/,
  ],
  [
    'news',
    /\b(breaking( news)?|live updates?|latest news|news conference|press conference|announced today|what we know|explained|reportedly|statement on|official statement|in pictures|headlines?)\b/,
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
    /\b(weather (warning|alert|forecast)|met [eé]ireann|met office|status (yellow|orange|red)|flood (warning|alert)|weather \w+|storm \w+ (hits|batters|warning))\b/,
  ],
  ['lottery', /\b(lotto|lottery|euromillions|powerball|mega millions)\b/],
]

/** Source categories that are never reel material. */
const BLOCKED_CATEGORIES = new Set([
  'politics',
  'news-politics',
  'elections',
  'crime',
  'war',
  'news',
  'obituary',
  'sports-news',
])

/**
 * Topics from curated creator-trend roundups (`ROUNDUP_CATEGORY`): only their title is
 * screened. Their descriptions talk about shops, deals and "police the comments" and are
 * written for creators, not news.
 */
const TRUSTED_CATEGORIES = new Set(['creator-trend'])

/** Sports teams and fixtures ("wales vs japan"): match chatter, not a reel format. */
const SPORTS =
  /\b(vs?\.?|versus)\b.+|\b(fc|man city|man united|man utd|rovers|gaa|nfl|nba|nhl|mlb|premier league|champions league|six nations|rugby|hurling|football|soccer|basketball|grand prix|f1|ufc|boxing|cricket|darts|snooker|golf|tennis)\b/

/**
 * What creator content sounds like: a format, a challenge, a dance, a meme, a sound, an
 * aesthetic, a "…core" or "…era". A topic from a news-heavy source (X trends) is kept only
 * when it says one of these; a bare name there is almost always news.
 */
const CREATOR_CUE =
  /\b(challenges?|trends?|trending|memes?|dances?|choreo(graphy)?|aesthetic|\w+core|\w+ era|era|pov|grwm|get ready with me|outfits?|ootd|recipes?|hauls?|tutorials?|transitions?|lip ?sync|duets?|stitch|filters?|templates?|capcut|edit|edits|vlogs?|day in (my|the) life|glow ?up|asmr|prank|skit|reveal|storytime|photo ?dump|dump|sound|audio|remix|song|playlist|hashtag|reels?|tiktok|viral|hack|routine|unboxing|cosplay|nails|makeup|skincare|look|vibe|vibes|mood|walk|dupe|wrapped|recap|countdown|advent|christmas|holiday|halloween|valentines?)\b/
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

/**
 * News words inside a hashtag, where there are no word boundaries ("#ripmatthewperry",
 * "#electionnight", "#prayforjapan"). Substrings that are also everyday words ("war" in
 * "warmup", "vote" in "devoted") are left out; the LLM screen catches what this misses.
 */
const HASHTAG_NEWS =
  /died|death|obituar|funeral|election|votefor|prayfor|standwith|breakingnews|shooting|killed|murder|massacre|earthquake|hurricane|wildfire|ceasefire|genocide|protest|impeach|^rip(?!ple|tide|ped|curl|stick)|restinpeace|^news|news$/

/** Why a short text (a hashtag) is not reel material, if it is not. */
export const blockReason = (text: string): string | undefined => {
  const t = lower(text)
  const hit = BLOCK.find(([, re]) => re.test(t))?.[0]
  if (hit) return hit
  return !/\s/.test(t) && HASHTAG_NEWS.test(t.replace(/^#/, '')) ? 'news' : undefined
}

/** The creator cues inside a hashtag ("#housewifechallenge", "#christmasnails"). */
const CREATOR_CUE_TAG =
  /challenge|trend|meme|dance|choreo|aesthetic|core$|era$|pov|grwm|outfits?|ootd|recipe|haul|tutorial|transition|lipsync|duet|stitch|filter|template|capcut|edit|vlog|dayinmylife|glowup|asmr|prank|skit|reveal|storytime|photodump|sound|audio|remix|nails|makeup|skincare|vibes?$|mood|dupe|wrapped|recap|advent|christmas|xmas|holiday|halloween|valentine/

/**
 * True when the text names creator content (a format, challenge, sound, aesthetic…). A
 * single word (a hashtag) is searched inside, since hashtags have no word boundaries.
 */
export const hasCreatorCue = (text: string): boolean => {
  const t = lower(text).replace(/^#/, '')
  return CREATOR_CUE.test(t) || (!/\s/.test(t) && CREATOR_CUE_TAG.test(t))
}

/** Niches of any text (topic, song title, hashtag). */
export const nichesOf = (text: string, category?: string): Niche[] => {
  const t = lower(text)
  const out = new Set<Niche>(NICHES.filter((n) => NICHE_WORDS[n].test(t)))
  const fromCat = category ? CATEGORY_NICHE[category.toLowerCase()] : undefined
  if (fromCat) out.add(fromCat)
  return NICHES.filter((n) => out.has(n))
}

export interface ClassifyOptions {
  /**
   * The source is news-heavy (X trends): keep the topic only when it names creator content
   * (`hasCreatorCue`). A bare trending name there is almost always a news story.
   */
  requireCue?: boolean
}

/**
 * Classifies a topic from its title, the extra text the source gave (a description or a
 * headline) and the source's own category. The extra text only counts for blocking when the
 * title itself is short (a name), so "taylor swift" is not dropped because one article
 * mentions a court; curated creator-trend roundups are judged by their title alone.
 */
export const classifyTopic = (
  title: string,
  extra = '',
  category?: string,
  opts: ClassifyOptions = {},
): TopicVerdict => {
  const t = lower(title)
  const cat = category?.toLowerCase()
  const niches = nichesOf(`${title} ${extra}`, category)
  if (cat && BLOCKED_CATEGORIES.has(cat)) return { reelable: false, reason: cat, factor: 0, niches }
  const context = cat && TRUSTED_CATEGORIES.has(cat) ? '' : lower(extra)
  const short = t.split(' ').length <= 3 && context !== ''
  for (const [reason, re] of BLOCK) {
    // Snippets are noisy: only the strongest reasons count when matched outside the title.
    if (re.test(t) || (short && reason !== 'deals' && re.test(context)))
      return { reelable: false, reason, factor: 0, niches }
  }
  const cue = hasCreatorCue(t) || (context !== '' && hasCreatorCue(context))
  // Match chatter ("wales vs japan", "arsenal fc") is sports news; a sports *format* (a
  // football skills challenge, a gym edit) is kept at a lower weight.
  if (SPORTS.test(t))
    return cue
      ? { reelable: true, reason: 'sports', factor: 0.6, niches }
      : { reelable: false, reason: 'sports', factor: 0, niches }
  if (opts.requireCue && !cue) return { reelable: false, reason: 'news-like', factor: 0, niches }
  return { reelable: true, factor: 1, niches }
}
