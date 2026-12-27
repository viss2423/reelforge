/** Whether making a reel asks the language model (flow.ts): it is several GB, and slow to load. */
export const asksLanguageModel = (o: {
  vibe: string
  /** Videos among the clips: something may be said in them. */
  footage: boolean
  photos: number
  topic?: string
  trendHook?: string
}): boolean => {
  const styled = o.vibe !== 'natural'
  const told = Boolean(o.topic?.trim())
  if (o.footage) return styled || told
  // Three photos and more get their title from what they show.
  return styled && o.photos > 0 && (told || Boolean(o.trendHook?.trim()) || o.photos < 3)
}
