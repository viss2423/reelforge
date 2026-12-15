/**
 * Names in synced trend packs come from posts and models: "bold-itinerary-list",
 * "FairytaleOfNewYork", "Cozy vibes #WinterW&" (plus emoji), "Holiday Countdown · Driving Home for Chr"
 * (cut at 40 characters). This is the readable name a tile shows.
 */
export const presetName = (raw: string): string => {
  let s = raw
    .replace(/#\S*/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // A name cut mid-word at the generator's limit loses the cut part.
  if (raw.length >= 40 && s.includes(' · ')) s = s.slice(0, s.lastIndexOf(' · '))
  if (!s.includes(' ') && /[-_]|[a-z][A-Z]/.test(s))
    s = s
      .replace(/[-_]+/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .trim()
      .replace(/^\p{Ll}|(?<= )\p{Ll}/gu, (c) => c.toUpperCase())
  return s || raw.trim()
}
