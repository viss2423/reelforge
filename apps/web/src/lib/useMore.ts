import { useEffect, useRef, useState, type RefObject } from 'react'

/**
 * Shows a long grid a page at a time: the next one is added when the element with `ref` (shown
 * while `limit < total`) comes near the screen. A year of media at once keeps a phone busy for
 * seconds, for tiles nobody scrolls to.
 */
export const useMore = (
  total: number,
  page = 60,
): {
  limit: number
  ref: RefObject<HTMLDivElement | null>
  showMore: () => void
  /** Another filter: from the top again. */
  reset: () => void
} => {
  const [limit, setLimit] = useState(page)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current
    if (limit >= total || !node || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        observer.disconnect()
        setLimit((v) => v + page)
      },
      { rootMargin: '200px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [limit, total, page])
  return { limit, ref, showMore: () => setLimit((v) => v + page), reset: () => setLimit(page) }
}
