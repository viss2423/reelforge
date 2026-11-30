/**
 * On-demand loading of pack fonts for CSS previews (template cards, text/caption style tiles,
 * the font picker).
 *
 * Pack fonts are full TTFs (90–370 KB each, ~3.5 MB for the 15 families a template rail
 * touches), and the app is used over mobile data. So a face is never registered with
 * `document.fonts` up front (any laid-out text in that family — even in an off-screen card —
 * would make the browser fetch it). Instead a preview asks for its face only once it is near
 * the viewport; faces load through a small queue (at most `MAX_FONT_LOADS` at a time) and are
 * added to the document after they have loaded. Until then the preview renders in the system
 * font, so nothing waits on the network and a swap happens at most once per face.
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { api } from '@/api/index.ts'
import type { Packs } from '@/api/schemas.ts'

/** A face a preview wants: family plus the weight/style it renders in. */
export interface FontRequest {
  family: string
  weight: number
  italic: boolean
}

type FontFile = Packs['index']['fonts'][number]['files'][number]

/** Concurrent font downloads (keeps the network free for thumbnails and API calls). */
export const MAX_FONT_LOADS = 2

/**
 * The pack file that best renders `req`: same family, matching italic if there is one,
 * nearest weight (ties go to the heavier face, as CSS font matching does above 500).
 */
export const pickFontFile = (packs: Packs | undefined, req: FontRequest): FontFile | undefined => {
  const family = packs?.index.fonts.find((f) => f.family === req.family)
  if (!family || family.files.length === 0) return undefined
  const sameStyle = family.files.filter((f) => f.italic === req.italic)
  const pool = sameStyle.length > 0 ? sameStyle : family.files
  return pool.reduce((best, f) => {
    const d = Math.abs(f.weight - req.weight)
    const bd = Math.abs(best.weight - req.weight)
    return d < bd || (d === bd && f.weight > best.weight) ? f : best
  })
}

/* ------------------------------------------------------------------ loader state */

/** Files whose face is loaded and in `document.fonts`. */
const ready = new Set<string>()
/** Files loading or queued (a failed load stays here: no retry storm on a bad file). */
const started = new Map<string, Promise<boolean>>()
const waiting: Array<() => void> = []
let active = 0
const listeners = new Set<() => void>()

const notify = () => {
  for (const l of listeners) l()
}

const pump = () => {
  while (active < MAX_FONT_LOADS && waiting.length > 0) {
    active++
    waiting.shift()!()
  }
}

const canLoad = (): boolean => typeof FontFace !== 'undefined' && typeof document !== 'undefined'

/** Whether `req`'s face is ready to render (true where fonts can't be loaded at all). */
export const isPackFontReady = (packs: Packs | undefined, req: FontRequest): boolean => {
  const file = pickFontFile(packs, req)
  return !file || !canLoad() || ready.has(file.path)
}

/**
 * Loads the face for `req` (idempotent; queued behind at most `MAX_FONT_LOADS` others).
 * Resolves true once it can render, false if the family is unknown or the load failed.
 */
export const loadPackFont = (packs: Packs | undefined, req: FontRequest): Promise<boolean> => {
  const file = pickFontFile(packs, req)
  if (!file || !canLoad()) return Promise.resolve(false)
  const known = started.get(file.path)
  if (known) return known
  const p = new Promise<boolean>((resolve) => {
    waiting.push(() => {
      const face = new FontFace(req.family, `url("${api.packFileUrl(file.path)}")`, {
        weight: String(file.weight),
        style: file.italic ? 'italic' : 'normal',
        display: 'swap',
      })
      void face
        .load()
        .then(
          () => {
            document.fonts.add(face)
            ready.add(file.path)
            return true
          },
          () => false,
        )
        .then((ok) => {
          active--
          pump()
          if (ok) notify()
          resolve(ok)
        })
    })
  })
  started.set(file.path, p)
  pump()
  return p
}

/** Test hook: forget every face (the document's FontFaceSet is left alone). */
export const resetPackFontsForTest = (): void => {
  ready.clear()
  started.clear()
  waiting.length = 0
  active = 0
  notify()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/* ------------------------------------------------------------------ hooks */

/**
 * True once `ref`'s element has come within `margin` of the viewport (stays true). Where
 * IntersectionObserver is missing, everything counts as near.
 */
export const useNearViewport = (ref: RefObject<Element | null>, margin = '200px'): boolean => {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: margin },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [ref, margin, near])
  return near
}

/**
 * Whether `req`'s pack face can be used yet; starts loading it once `wanted` (e.g. the
 * preview is near the viewport). Unknown families report true (they never load anything).
 */
export const usePackFont = (
  packs: Packs | undefined,
  req: FontRequest | undefined,
  wanted: boolean,
): boolean => {
  // Read through the store (not beside it): a memoizing compiler can't cache a stale answer.
  const check = () => !req || isPackFontReady(packs, req)
  const ok = useSyncExternalStore(subscribe, check, check)
  const family = req?.family
  const weight = req?.weight
  const italic = req?.italic
  useEffect(() => {
    if (!wanted || ok || family === undefined) return
    void loadPackFont(packs, { family, weight: weight ?? 400, italic: italic ?? false })
  }, [wanted, ok, packs, family, weight, italic])
  return ok
}
