/**
 * The edit formats trending in late November 2026 (research: trends.md §3) as compact,
 * beat-based specs, and the compiler that turns them into pack templates.
 *
 * A spec says what a creator would say: "12 clips, 2 beats each at 100 BPM, hard cuts, a
 * month label on every clip". The compiler turns beats into whole-beat microsecond durations
 * (so cuts land on the beat), caps transitions at half of the neighbouring slots, and fills
 * in the pack's refs. `scripts/formats.mjs` writes the result into the monthly trend pack;
 * `node scripts/build-packs.mjs --generate` then renders the thumbnails.
 *
 * Content is original and generic: no platform, creator, brand or song names.
 */

const TP = 'trending-2026-11'
const E = 'essentials'

/** Default transition lengths (µs) by type; capped per slot by the compiler. */
const TRANSITION_US = {
  flash: 120_000,
  whip: 200_000,
  glitch: 150_000,
  spin: 250_000,
  zoomin: 250_000,
  fade: 300_000,
  dissolve: 300_000,
  fadeblack: 300_000,
  slideleft: 250_000,
  slideup: 250_000,
}

/** `n` copies of a slot spec (with optional per-copy overrides). */
const rep = (n, slot, each = () => ({})) =>
  Array.from({ length: n }, (_, i) => ({ ...slot, ...each(i) }))

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/**
 * Specs. `slots[].beats` are whole beats at `bpm`; `t` = transition into the slot; `text` +
 * `preset` = on-screen text; `fx` = effect refs; `filter`, `speed` as in the schema.
 */
export const FORMATS = [
  {
    id: 'year-recap-months',
    name: 'Not Much This Year',
    description:
      'Twelve clips, one per month, cut hard on every other beat: the "I feel like I haven\'t done much this year" recap.',
    tags: ['recap', 'year-in-review', 'photo-dump', 'beat-sync', 'new'],
    score: 92,
    bpm: 100,
    expiresAt: '2027-01-06',
    music: 'Nostalgic indie build, ~100 BPM',
    slots: rep(12, { beats: 2, kind: 'any' }, (i) => ({
      text: i === 0 ? "i feel like i haven't done much this year" : `a random day in ${MONTHS[i]}`,
      preset: i === 0 ? `${TP}/title-minimal` : `${TP}/label-day`,
    })),
  },
  {
    id: 'then-and-now',
    name: 'Then and Now',
    description: 'An old photo, then the recreation today, switched on the drop.',
    tags: ['then-and-now', 'before-and-after', 'throwback', 'recreation', 'new'],
    score: 88,
    bpm: 96,
    expiresAt: '2026-12-26',
    music: 'Reflective build into a drop, ~96 BPM',
    slots: [
      {
        beats: 8,
        kind: 'image',
        filter: `${TP}/sepia-memory`,
        text: '2019',
        preset: `${TP}/title-throwback`,
      },
      { beats: 8, kind: 'any', t: 'flash', text: '2026', preset: `${TP}/title-throwback` },
    ],
  },
  {
    id: 'switch-to-christmas',
    name: "It's Time (Christmas Switch)",
    description:
      'Two matched tripod shots, before and after decorating, switched exactly on the cue.',
    tags: ['holiday', 'christmas', 'transition', 'before-and-after', 'new'],
    score: 91,
    bpm: 120,
    expiresAt: '2026-12-26',
    music: 'Festive pop with a clear cue, ~120 BPM',
    slots: [
      {
        beats: 6,
        kind: 'video',
        text: "it's november... you know what that means",
        preset: `${TP}/title-minimal`,
      },
      {
        beats: 6,
        kind: 'video',
        t: 'flash',
        filter: `${TP}/cozy-holiday`,
        fx: [`${TP}/flash-beat`],
        text: "it's time",
        preset: `${TP}/title-kinetic`,
      },
    ],
  },
  {
    id: 'dear-santa',
    name: 'Dear Santa, I’m a Size…',
    description: 'One shot, a setup line on beat one and the punchline on beat five.',
    tags: ['holiday', 'christmas', 'comedy', 'text-pop', 'new'],
    score: 84,
    bpm: 100,
    expiresAt: '2026-12-25',
    music: 'Playful holiday jingle, ~100 BPM',
    slots: [
      {
        beats: 4,
        kind: 'video',
        text: "dear santa, i'm a size...",
        preset: `${TP}/hook-pov`,
      },
      {
        beats: 6,
        kind: 'video',
        text: '...and i have been very good this year',
        preset: `${TP}/hook-pov`,
      },
    ],
  },
  {
    id: 'appointment-timestamps',
    name: 'Appointment Timestamps',
    description:
      'Six moments of an appointment or workday with the real time on each, cut on the bar lines.',
    tags: ['day-in-my-life', 'vlog', 'timestamps', 'routine', 'new'],
    score: 86,
    bpm: 128,
    expiresAt: '2026-12-26',
    music: 'Light house groove, ~128 BPM',
    slots: rep(6, { beats: 8, kind: 'video', preset: `${TP}/label-day` }, (i) => ({
      text: [
        '09:12 - arrived',
        '09:40 - prep',
        '10:15 - the work',
        '11:02 - details',
        '11:30 - the result',
        '11:34 - walk out',
      ][i],
    })),
  },
  {
    id: 'festive-walkthrough',
    name: 'Slow Festive Walk-Through',
    description:
      'One continuous walk-through in four parts, slowing to half speed on every stop. No cuts to notice.',
    tags: ['holiday', 'cozy', 'walkthrough', 'shop', 'new'],
    score: 82,
    bpm: 120,
    expiresAt: '2026-12-26',
    music: 'Warm acoustic holiday, ~120 BPM',
    slots: [
      { beats: 8, kind: 'video', filter: `${TP}/cozy-holiday` },
      { beats: 8, kind: 'video', filter: `${TP}/cozy-holiday`, speed: 0.5 },
      { beats: 8, kind: 'video', filter: `${TP}/cozy-holiday` },
      {
        beats: 8,
        kind: 'video',
        filter: `${TP}/cozy-holiday`,
        speed: 0.5,
        text: 'comment SHOP for the list',
        preset: `${TP}/cta-comment`,
      },
    ],
  },
  {
    id: 'soft-launch-reveal',
    name: 'Soft Launch → Reveal',
    description:
      'Four quick teaser close-ups (hands, two coffees, a silhouette), then a hard cut to the full reveal on the chorus.',
    tags: ['reveal', 'soft-launch', 'relationship', 'teaser', 'new'],
    score: 85,
    bpm: 110,
    expiresAt: '2026-12-26',
    music: 'Romantic pop into the chorus, ~110 BPM',
    slots: [
      ...rep(4, { beats: 2, kind: 'any' }),
      {
        beats: 8,
        kind: 'video',
        t: 'flash',
        fx: [`${TP}/flash-beat`],
        text: 'soft launch to hard launch',
        preset: `${TP}/title-minimal`,
      },
    ],
  },
  {
    id: 'story-offer-reveal',
    name: 'Story → Offer Reveal',
    description:
      'A short behind-the-scenes story; the offer, date and keyword appear only on the last frame.',
    tags: ['product', 'offer', 'reveal', 'small-business', 'new'],
    score: 83,
    bpm: 120,
    expiresAt: '2026-12-03',
    music: 'Upbeat build with a drop, ~120 BPM',
    slots: [
      ...rep(4, { beats: 4, kind: 'video' }),
      {
        beats: 6,
        kind: 'any',
        t: 'flash',
        fx: [`${TP}/flash-beat`],
        text: 'this weekend only - comment GIFT',
        preset: `${TP}/label-price`,
      },
    ],
  },
  {
    id: 'text-zoom',
    name: 'Quiet Text Zoom',
    description: 'One ambient clip and a single small line of text, held for eight slow beats.',
    tags: ['minimal', 'aesthetic', 'quote', 'text-zoom', 'new'],
    score: 80,
    bpm: 120,
    expiresAt: '2026-12-26',
    music: 'Soft ambient piano, ~120 BPM (half-time feel)',
    slots: [
      {
        beats: 16,
        kind: 'video',
        fx: [`${E}/glow-soft`],
        text: 'some days are just for slowing down',
        preset: `${TP}/title-minimal`,
      },
    ],
  },
  {
    id: 'month-dump-soft',
    name: 'Month Dump (Soft)',
    description:
      'Ten moments of the month with gentle crossfades on the beat and a warm film look.',
    tags: ['photo-dump', 'recap', 'carousel', 'film', 'new'],
    score: 87,
    bpm: 100,
    expiresAt: '2026-12-31',
    music: 'Dreamy indie pop, ~100 BPM',
    slots: rep(10, { beats: 2, kind: 'any', filter: `${TP}/warm-400-film` }, (i) => ({
      ...(i > 0 ? { t: 'dissolve' } : { text: 'november', preset: `${TP}/title-minimal` }),
    })),
  },
  {
    id: 'sd-card-dump',
    name: 'Lately on My SD Card',
    description:
      'A camcorder-style intro, then sixteen flash cuts on every beat with a digicam look.',
    tags: ['photo-dump', 'y2k', 'digicam', 'camcorder', 'beat-sync', 'new'],
    score: 89,
    bpm: 128,
    expiresAt: '2026-12-26',
    music: 'Glitchy electro-pop, ~128 BPM',
    slots: [
      {
        beats: 2,
        kind: 'any',
        filter: `${TP}/y2k-digicam`,
        fx: [`${TP}/vhs-2000s`],
        text: 'lately on my sd card',
        preset: `${TP}/title-throwback`,
      },
      ...rep(16, { beats: 1, kind: 'any', filter: `${TP}/y2k-digicam`, t: 'flash' }),
    ],
  },
  {
    id: 'silly-little-life',
    name: 'My Silly Little Life',
    description: 'Twenty tiny handheld moments, one per beat.',
    tags: ['photo-dump', 'day-in-my-life', 'vlog', 'beat-sync', 'new'],
    score: 86,
    bpm: 110,
    expiresAt: '2026-12-26',
    music: 'Bouncy lo-fi pop, ~110 BPM',
    slots: rep(20, { beats: 1, kind: 'any', filter: `${E}/natural-pop` }, (i) =>
      i === 0 ? { text: 'my silly little life', preset: `${TP}/quote-handwritten` } : {},
    ),
  },
  {
    id: 'nonchalant-throwback',
    name: 'Nonchalant → Throwback',
    description:
      'Someone acting cool today, then a hard cut on the beat switch to the old footage that proves otherwise.',
    tags: ['comedy', 'throwback', 'family', 'pov', 'new'],
    score: 84,
    bpm: 100,
    expiresAt: '2026-12-26',
    music: 'Smooth beat with a switch-up, ~100 BPM',
    slots: [
      {
        beats: 6,
        kind: 'video',
        text: 'when they act nonchalant but there was a time',
        preset: `${TP}/hook-pov`,
      },
      { beats: 8, kind: 'video', filter: `${TP}/throwback-2016`, fx: [`${TP}/vhs-2000s`] },
    ],
  },
  {
    id: 'reaction-cut-drama',
    name: 'Reaction-Cut Drama',
    description:
      'Ten reaction shots cut on the beat to a topic label, with one slow sip held for a full bar.',
    tags: ['comedy', 'reaction', 'friends', 'dinner', 'new'],
    score: 83,
    bpm: 120,
    expiresAt: '2026-12-26',
    music: 'Dramatic strings, ~120 BPM',
    slots: rep(10, { beats: 2, kind: 'video' }, (i) =>
      i === 0
        ? { text: 'someone mentions travel', preset: `${TP}/label-tip` }
        : i === 5
          ? { beats: 4, speed: 0.5 }
          : {},
    ),
  },
  {
    id: 'overthinking-repeat',
    name: 'Overthinking (Repeat)',
    description:
      'The same line four times in jump cuts, punching in a little more on every repeat.',
    tags: ['comedy', 'lip-sync', 'relatable', 'storytime', 'new'],
    score: 81,
    bpm: 100,
    expiresAt: '2026-12-26',
    music: 'Looping spoken-word beat, ~100 BPM',
    slots: rep(4, { beats: 4, kind: 'video', fx: [`${TP}/beat-punch`] }, (i) =>
      i === 0 ? { text: 'rereading a text for the tenth time', preset: `${TP}/hook-pov` } : {},
    ),
  },
  {
    id: 'everybody-except-me',
    name: 'Everybody… Except Me',
    description: 'Everyone doing the normal thing, then you doing your version, hit on the cue.',
    tags: ['comedy', 'pov', 'relatable', 'new'],
    score: 85,
    bpm: 110,
    expiresAt: '2026-12-26',
    music: 'Chant-style beat with a hit, ~110 BPM',
    slots: [
      { beats: 8, kind: 'video', text: 'everybody:', preset: `${TP}/label-tip` },
      {
        beats: 8,
        kind: 'video',
        t: 'flash',
        fx: [`${TP}/flash-beat`],
        text: 'me:',
        preset: `${TP}/label-tip`,
      },
    ],
  },
  {
    id: 'wish-ironic-result',
    name: 'Wish → Ironic Result',
    description: 'Make a wish, snap, and get exactly what you asked for (not what you meant).',
    tags: ['comedy', 'transition', 'snap', 'pov', 'new'],
    score: 82,
    bpm: 110,
    expiresAt: '2026-12-26',
    music: 'Magical chime into a beat, ~110 BPM',
    slots: [
      { beats: 6, kind: 'video', text: 'i wish for...', preset: `${TP}/hook-pov` },
      { beats: 1, kind: 'video', t: 'flash', fx: [`${TP}/flash-beat`] },
      { beats: 6, kind: 'video', t: 'whip' },
    ],
  },
  {
    id: 'confetti-drop',
    name: 'Pop on the Drop',
    description: 'One shot that builds, then a speed ramp and a flash exactly on the drop.',
    tags: ['beat-sync', 'drop', 'celebration', 'transition', 'new'],
    score: 84,
    bpm: 128,
    expiresAt: '2026-12-26',
    music: 'Big-room build and drop, ~128 BPM',
    slots: [
      { beats: 8, kind: 'video' },
      { beats: 4, kind: 'video', speed: 0.5, fx: [`${TP}/flash-beat`, `${TP}/zoom-pulse-hard`] },
    ],
  },
  {
    id: 'runway-turn',
    name: 'Runway Turn Reveal',
    description: 'A wide full-body walk, then a zoom punch on the beat as you turn.',
    tags: ['outfit-transition', 'fashion', 'ootd', 'runway', 'new'],
    score: 87,
    bpm: 130,
    expiresAt: '2026-12-26',
    music: 'Fashion runway beat, ~130 BPM',
    slots: [
      { beats: 6, kind: 'video' },
      { beats: 4, kind: 'video', fx: [`${TP}/beat-punch`] },
    ],
  },
  {
    id: 'goals-list',
    name: 'Goals for Next Year',
    description: 'A lyric shot, then four progress clips with one goal line per bar.',
    tags: ['goals', 'new-year', 'motivation', 'list', 'new'],
    score: 86,
    bpm: 120,
    expiresAt: '2027-01-10',
    music: 'Uplifting anthem, ~120 BPM',
    slots: [
      { beats: 4, kind: 'video', text: 'next year i will...', preset: `${TP}/title-minimal` },
      ...[
        '1. move somewhere new',
        '2. run the race',
        '3. learn to cook properly',
        '4. be a bit kinder to me',
      ].map((text) => ({
        beats: 4,
        kind: 'any',
        text,
        preset: `${TP}/label-tip`,
      })),
    ],
  },
  {
    id: 'episodic-story',
    name: 'Numbered Episode',
    description:
      'Part one of a story in six shots with voiceover and burned-in captions, ending on a cliffhanger.',
    tags: ['storytime', 'part-two', 'series', 'voiceover', 'new'],
    score: 85,
    bpm: 90,
    expiresAt: '2026-12-31',
    music: 'Low suspense bed, ~90 BPM',
    captionStyle: `${TP}/bold-podcast`,
    slots: [
      { beats: 8, kind: 'video', text: 'part 1 - day 1', preset: `${TP}/hook-storytime` },
      ...rep(4, { beats: 8, kind: 'video' }),
      {
        beats: 8,
        kind: 'video',
        t: 'fadeblack',
        text: 'follow for part 2',
        preset: `${TP}/hook-part-two`,
      },
    ],
  },
  {
    id: 'add-to-cart',
    name: 'Add to Cart',
    description: 'Eight finds, one per beat, each landing with a punch.',
    tags: ['product', 'haul', 'gift-guide', 'beat-sync', 'new'],
    score: 84,
    bpm: 120,
    expiresAt: '2026-12-24',
    music: 'Bright pop with a steady kick, ~120 BPM',
    slots: [
      { beats: 2, kind: 'any', text: 'adding to cart:', preset: `${TP}/label-price` },
      ...rep(8, { beats: 1, kind: 'image', fx: [`${TP}/beat-punch`] }),
    ],
  },
  {
    id: 'ranking-countdown',
    name: 'Ranking, Five to One',
    description: 'Five clips counted down from five to one, cut on the bars.',
    tags: ['countdown', 'tier-list', 'ranking', 'list', 'new'],
    score: 83,
    bpm: 100,
    expiresAt: '2026-12-31',
    music: 'Steady hip-hop beat, ~100 BPM',
    slots: rep(5, { beats: 4, kind: 'any', preset: `${E}/countdown-number` }, (i) => ({
      text: `#${5 - i}`,
    })),
  },
  {
    id: 'me-vs-them',
    name: 'Me vs Them',
    description:
      'Two sides compared shot for shot, alternating on every bar (a split-screen in sequence).',
    tags: ['comparison', 'comedy', 'before-and-after', 'relatable', 'new'],
    score: 80,
    bpm: 120,
    expiresAt: '2026-12-26',
    music: 'Punchy beat, ~120 BPM',
    slots: rep(6, { beats: 4, kind: 'video' }, (i) => ({
      text: i % 2 === 0 ? 'them' : 'me',
      preset: i % 2 === 0 ? `${E}/label-before` : `${E}/label-after`,
    })),
  },
  {
    id: 'chore-waltz',
    name: 'Chore Waltz',
    description:
      'A cleaning routine in slow motion, one movement per waltz bar (three beats), gliding between them.',
    tags: ['routine', 'cleaning', 'reset', 'slow-motion', 'new'],
    score: 81,
    bpm: 90,
    expiresAt: '2026-12-26',
    music: 'Classical waltz in 3/4, ~90 BPM',
    slots: rep(6, { beats: 3, kind: 'video', speed: 0.5 }, (i) =>
      i === 0
        ? { text: 'the sunday reset waltz', preset: `${TP}/quote-handwritten` }
        : { t: 'dissolve' },
    ),
  },
  {
    id: 'game-loading-intro',
    name: 'Game Loading Screen',
    description:
      'Open-world game style: a neon-graded poster shot with a loading line, then the title card zoom.',
    tags: ['gaming', 'intro', 'neon', 'cinematic', 'new'],
    score: 86,
    bpm: 120,
    expiresAt: '2026-12-31',
    music: 'Moody synthwave, ~120 BPM',
    slots: [
      {
        beats: 6,
        kind: 'any',
        filter: `${TP}/night-neon`,
        fx: [`${TP}/beat-punch`],
        text: 'loading...',
        preset: `${TP}/title-neon`,
      },
      {
        beats: 4,
        kind: 'any',
        t: 'zoomin',
        filter: `${TP}/night-neon`,
        fx: [`${TP}/zoom-pulse-hard`],
        text: 'mission: monday',
        preset: `${TP}/title-kinetic`,
      },
    ],
  },
]

/** Whole-beat duration in integer microseconds. */
export const beatsUs = (beats, bpm) => Math.round((beats * 60_000_000) / bpm)

/** Spec → TemplatePreset (pack JSON). */
export const compileFormat = (f) => {
  const durations = f.slots.map((s) => beatsUs(s.beats, f.bpm))
  const slots = f.slots.map((s, i) => {
    const duration = durations[i]
    const slot = { duration, kind: s.kind ?? 'any' }
    if (s.filter) slot.filter = s.filter
    if (s.fx?.length) slot.effects = s.fx
    if (s.speed !== undefined && s.speed !== 1) slot.speed = s.speed
    if (s.t && i > 0) {
      const cap = Math.floor(Math.min(duration, durations[i - 1]) / 2)
      const d = Math.min(TRANSITION_US[s.t] ?? 250_000, cap)
      if (d >= 50_000) slot.transitionIn = { type: s.t, duration: d }
    }
    if (s.text) slot.text = { text: s.text, preset: s.preset }
    return slot
  })
  return {
    id: f.id,
    name: f.name,
    trendScore: f.score,
    tags: f.tags,
    description: f.description,
    fps: 30,
    slots,
    ...(f.captionStyle ? { captionStyle: f.captionStyle } : {}),
    musicHint: { title: f.music, bpm: f.bpm },
    expiresAt: f.expiresAt,
  }
}
