/**
 * What a message forbids to take out ("don't remove the dog", "nothing should be deleted",
 * "koi photo mat hatao"), told apart from what it asks to take out, clause by clause.
 */

/** Taking something out, as said after "don't", "never", "without"… */
const TAKE = String.raw`(?:remov\w*|delet\w*|drop\w*|los(?:e|ing)|skip\w*|cut\w*|trim\w*|chop\w*|shorten\w*|snip\w*|exclud\w*|ditch\w*|scrap\w*|discard\w*|eras\w*|hid(?:e|ing)|toss\w*|yeet\w*|omit\w*|get(?:ting)? rid|(?:tak(?:e|ing)|leav(?:e|ing)|throw(?:ing)?|kick(?:ing)?|cross(?:ing)?|edit(?:ing)?) (?:\S+ ){0,5}?(?:out|off|away))`
/** Taken out, as said of the thing itself ("should not be removed", "nothing gets lost"). */
const TAKEN = String.raw`(?:removed|deleted|dropped|lost|skipped|trimmed|chopped|shortened|excluded|ditched|scrapped|discarded|erased|hidden|tossed|omitted|gone|missing|(?:be|being|get|gets|getting|is|are) (?:cut|removing|deleting)|cut out|(?:taken|left|thrown|kicked|edited) (?:out|off|away))`
const NOT = String.raw`(?:don'?t|do not|does not|doesn'?t|never|not|without|avoid|shouldn'?t|mustn'?t|must not|can'?t|cannot|won'?t|instead of|rather than|no need to)`
/** Small words between the two: "don't you dare ever delete", "I don't want to lose". */
const BETWEEN = String.raw`(?:you dare|please|pls|ever|even|want|wanting|wanna|like|need|going|gonna|to|have|start|try|be|go|and|actually|really|accidentally|also|at all|let it|let me)`

/** From the "don't" on. ("Why don't you remove it?" asks.) */
const ACTIVE = new RegExp(
  String.raw`(?<!\bwhy )\b(?:${NOT}(?: ${BETWEEN}){0,5} ${TAKE}|no (?:more )?(?:removing|deleting|dropping|cutting|skipping|trimming|losing)|don'?t (?:want|let|like) (?:\S+ ){1,6}${TAKEN})(?!\w)`,
  'u',
)
/** Said of the whole clause, the thing itself first. */
const PASSIVE = [
  new RegExp(
    String.raw`(?:\bnot|\bnever|n'?t|\bcannot) (?:\w+ )?(?:be|get|go|end up) (?:\w+ )?${TAKEN.replace('(?:be|being|get|gets|getting|is|are) (?:cut|removing|deleting)', 'cut')}\b`,
    'u',
  ),
  new RegExp(
    String.raw`\b(?:no|none|nothing|not (?:one|a single)|neither)\b (?:\S+ ){0,6}${TAKEN}\b`,
    'u',
  ),
  // "Mat hatao", "hatana nahi" (but "ye nahi chahiye, hata do" and "hata do na" ask).
  /\b(?:mat|nahi|nahin|na) (?:(?!chahiye)\S+ )?(?:hata\w*|nikal\w*|nikaal\w*|kaat\w*|kat\w*|uda\w*|delete|remove|cut|drop)\b/u,
  /\b(?:hata\w*|nikal\w*|nikaal\w*|kaat\w*|delete|remove|cut|drop) (?:mat|nahi|nahin)\b/u,
  /(?:मत|नहीं)\s+(?:हटा|निकाल|काट)|(?:हटा|निकाल|काट)\S*\s+(?:मत|नहीं)/u,
  /\b(?:no|sin|sans|ne|pas|nicht|ohne|nichts|keine?s?|jamais|nunca)\s(?:\S+ ){0,4}(?:quit\w*|elimin\w*|borr\w*|supprim\w*|retir\w*|enl[eè]v\w*|entfern\w*|lösch\w*)/u,
  /\bn'(?:enl[eè]v|élimin)\w*/u,
  /\b(?:entfern\w*|lösch\w*) (?:\S+ ){0,4}nicht\b/u,
]
/** "Don't remove anything except the dog" gives the dog up. */
const EXCEPT =
  /\b(?:any\w*|nothing|none)\b(?: \S+){0,2} (?:except|other than|apart from|besides|but for)(?: for)? (.+)$/u
const ENDS =
  /([.;!?,\n]+(?!\d)|\s[-–—]+\s|\b(?:but|and|then|because|cause|since|while|so|however|though)\b|&)/u
/** "…, the cat" and "…and the cat" go on with what was forbidden right before. */
const GOES_ON =
  /^(?:or |nor )?(?:the|my|that|this|those|these|photo|pic|clip|number|any)\b(?: \S+){0,4}$/u
/** "Drop the cat but not the dog". */
const NOT_THAT = /^(?:not|never) (?:the|my|that|this|those|these|photo|pic|clip|number)\b/u
const TAKES_OUT = new RegExp(String.raw`\b${TAKE}\b`, 'u')

export interface Forbidden {
  /** The message without what it forbids. */
  asks: string
  /** What must stay, as said, one thing each ("remove the dog"). */
  stays: string[]
}

/** Splits a normalized message into what it asks and what it forbids to take out. */
export const forbidden = (q: string): Forbidden => {
  const stays: string[] = []
  let asks = ''
  /** What the clause before did, for one that only goes on. */
  let before: 'forbids' | 'takes' | undefined
  const parts = q.split(ENDS)
  for (let i = 0; i < parts.length; i += 2) {
    const c = parts[i]!.trim()
    const joint = parts[i + 1] ?? ''
    let left = c
    if (c) {
      const at = PASSIVE.some((re) => re.test(c)) ? 0 : (ACTIVE.exec(c)?.index ?? -1)
      const ellipsis = before === 'takes' && NOT_THAT.test(c)
      if (at >= 0 || ellipsis || (before === 'forbids' && GOES_ON.test(c))) {
        const from = Math.max(at, 0)
        const no = c.slice(from)
        const but = EXCEPT.exec(no)
        stays.push(...(but ? no.slice(0, but.index) : no).split(/ (?:or|nor) /u))
        left = `${c.slice(0, from)}${but ? ` remove ${but[1]!}` : ''}`
        before = 'forbids'
      } else before = TAKES_OUT.test(c) ? 'takes' : undefined
    }
    asks += ` ${left.trim()} ${joint}`
  }
  return { asks: asks.replace(/\s+/g, ' ').trim(), stays }
}

/** Words of a ban that name no thing in particular ("anything", "any of my photos"). */
const GENERAL = new RegExp(
  String.raw`\b(?:${TAKE}|${TAKEN}|${NOT}|${BETWEEN}|any\w*|nothing|none|no|all|every\w*|each|single|the|a|an|my|our|of|these|those|that|this|them|they|it|its|is|are|was|i|we|you|photos?|pics?|pictures?|images?|clips?|videos?|shots?|ones?|stuff|things?|should|must|may|can|could|would|will|be|get|gets|got|from|in|out|off|away|rid|mat|nahi|nahin|na|koi|bhi|kuch|karo|karna|do|just|only|time|reel|edit|end|start|beginning|ending|here|there|though|else|more|too|either)\b`,
  'gu',
)
/** Whether a ban names a thing, rather than everything. */
export const namesOne = (stay: string): boolean =>
  /\p{L}{3}|\d/u.test(stay.replace(GENERAL, ' ').replace(GENERAL, ' '))
