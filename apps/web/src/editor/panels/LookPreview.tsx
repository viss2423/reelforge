/**
 * Filter and effect tiles drawn on the clip's own picture, so the choice is made by looking
 * at the reel and not at a stock scene. Filters run the pack's LUT (every second point of it,
 * which nobody can tell at this size) over a small still;
 * effects are a CSS likeness of the motion (the real one needs the frame clock).
 */
import type { EffectPreset } from '@reelforge/core'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api/index.ts'
import { useNearViewport } from '@/lib/packFontLoader.ts'
import { applyCube, parseCube, type CubeLut } from '@/preview/color/cube.ts'

const SIZE = 240

/** One entry per URL; a failure is forgotten so the next tile tries again. */
const remember = <T,>(load: (url: string) => Promise<T>, max: number) => {
  const kept = new Map<string, Promise<T>>()
  return (url: string): Promise<T> => {
    let p = kept.get(url)
    if (!p) {
      p = load(url)
      kept.set(url, p)
      p.catch(() => kept.delete(url))
      if (kept.size > max) kept.delete(kept.keys().next().value!)
    }
    return p
  }
}

const loadLut = remember<CubeLut>(async (url) => {
  const r = await fetch(url, { credentials: 'include' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return parseCube(await r.text())
}, 40)

/** The middle square of a still, SIZE px. */
const loadStill = remember<ImageData>(async (url) => {
  const img = new Image()
  img.crossOrigin = 'use-credentials'
  img.src = url
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('2D canvas unavailable')
  const side = Math.min(img.naturalWidth, img.naturalHeight)
  const x = (img.naturalWidth - side) / 2
  const y = (img.naturalHeight - side) / 2
  ctx.drawImage(img, x, y, side, side, 0, 0, SIZE, SIZE)
  return ctx.getImageData(0, 0, SIZE, SIZE)
}, 4)

/** The clip's picture through a filter; `fallback` until it is drawn, or if it cannot be. */
export function FilterPreview({
  assetId,
  lutPath,
  fallback,
}: {
  assetId: string
  lutPath: string
  fallback: ReactNode
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const near = useNearViewport(ref)
  const [drawn, setDrawn] = useState(false)
  useEffect(() => {
    if (!near) return
    const gone = new AbortController()
    Promise.all([loadStill(api.posterUrl(assetId)), loadLut(`${api.packFileUrl(lutPath)}?grid=17`)])
      .then(([still, lut]) => {
        const ctx = ref.current?.getContext('2d')
        if (gone.signal.aborted || !ctx) return
        const out = new ImageData(new Uint8ClampedArray(still.data), SIZE, SIZE)
        applyCube(lut, out.data)
        ctx.putImageData(out, 0, 0)
        setDrawn(true)
      })
      .catch(() => undefined) // the pack's own thumbnail stays
    return () => gone.abort()
  }, [near, assetId, lutPath])
  return (
    <>
      {!drawn && fallback}
      <canvas
        ref={ref}
        width={SIZE}
        height={SIZE}
        aria-hidden
        className="absolute inset-0 size-full object-cover"
        data-drawn={drawn}
      />
    </>
  )
}

/**
 * The clip's picture under a caption style or a template's opening line; `children` is that
 * text. Without a picture (empty reel, poster missing) the tile falls back to `fallback`.
 */
export function StillPreview({
  assetId,
  lutPath,
  fallback,
  children,
}: {
  assetId: string | undefined
  lutPath?: string | undefined
  fallback: ReactNode
  children?: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  if (!assetId || failed) return fallback
  return (
    <>
      <img
        src={api.posterUrl(assetId)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
        className="absolute inset-0 size-full object-cover"
      />
      {lutPath && <FilterPreview assetId={assetId} lutPath={lutPath} fallback={null} />}
      {children && (
        <span className="relative flex max-w-full justify-center self-end justify-self-center overflow-hidden pb-[26%]">
          {children}
        </span>
      )}
    </>
  )
}

/** The clip's picture moving roughly the way the effect moves it. */
export function EffectPreview({
  assetId,
  effect,
  fallback,
}: {
  assetId: string
  effect: EffectPreset['effect']
  fallback: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  if (failed) return fallback
  return (
    <span aria-hidden className="rf-fx absolute inset-0 overflow-hidden" data-fx={effect}>
      <img
        src={api.posterUrl(assetId)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailed(true)}
        className="size-full object-cover"
      />
    </span>
  )
}
