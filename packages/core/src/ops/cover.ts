/**
 * Reel cover: a chosen frame plus optional title text. `withCover` returns a copy of the
 * project with the title as an ordinary text clip on a top text track, so the preview
 * (libass in the browser) and the host's cover render (libass in FFmpeg) draw it the same way.
 */
import { newId } from '../ids.ts'
import {
  TextClip,
  TextStyle,
  type Project,
  type ProjectCover,
  type Track,
  type Us,
} from '../schema.ts'
import { clamp, clone } from './errors.ts'
import { projectDuration } from './project.ts'

/** Title looks offered by the cover picker. */
export const COVER_STYLES: Record<ProjectCover['style'], Partial<TextStyle>> = {
  bold: {
    fontFamily: 'Montserrat',
    fontWeight: 900,
    fontSize: 112,
    color: '#FFFFFF',
    strokeColor: '#000000',
    strokeWidth: 8,
    uppercase: true,
    lineHeight: 1.05,
    maxWidth: 940,
  },
  box: {
    fontFamily: 'Montserrat',
    fontWeight: 800,
    fontSize: 88,
    color: '#111111',
    strokeWidth: 0,
    backgroundColor: '#FFFFFFF0',
    backgroundPadding: 26,
    backgroundRadius: 18,
    shadowColor: '#00000000',
    maxWidth: 900,
  },
  clean: {
    fontFamily: 'Montserrat',
    fontWeight: 700,
    fontSize: 84,
    color: '#FFFFFF',
    strokeWidth: 0,
    shadowColor: '#000000B3',
    shadowBlur: 14,
    shadowY: 4,
    maxWidth: 900,
  },
}

/** Vertical centre of the title for each position (canvas px). */
export const COVER_Y: Record<ProjectCover['position'], number> = {
  top: 430,
  middle: 960,
  bottom: 1480,
}

/** Id of the scratch track `withCover` adds. */
export const COVER_TRACK_ID = 'cover_title'

/** The cover time clamped into the project (the first frame when no cover is set). */
export const coverTime = (p: Project): Us => {
  const d = projectDuration(p)
  return clamp(p.cover?.t ?? 0, 0, Math.max(0, d - 1))
}

/** Sets (or clears, with `undefined`) the cover. Times are clamped into the project. */
export function setCover(p: Project, cover: ProjectCover | undefined): void {
  if (!cover) {
    delete p.cover
    return
  }
  const title = cover.title?.trim()
  p.cover = {
    t: Math.round(clamp(cover.t, 0, Math.max(0, projectDuration(p) - 1))),
    style: cover.style,
    position: cover.position,
    ...(title ? { title: title.slice(0, 120) } : {}),
  }
}

/**
 * A copy of `p` with the cover title drawn as a text clip from the cover time for `span`
 * (default 1 s). Unchanged copy when there is no title.
 */
export function withCover(p: Project, cover = p.cover, span: Us = 1_000_000): Project {
  const out = clone(p)
  const title = cover?.title?.trim()
  if (!cover || !title) return out
  const t = Math.round(clamp(cover.t, 0, Math.max(0, projectDuration(p) - 1)))
  // Subtitles count in hundredths of a second: a title starting at 0.6667 s would only show
  // from 0.67 s, after the one frame the cover is made of. It starts on the hundredth before.
  const start = Math.floor(t / 10_000) * 10_000
  const style = TextStyle.parse(COVER_STYLES[cover.style])
  const clip = TextClip.parse({
    id: newId('cv_'),
    type: 'text',
    start,
    duration: Math.max(1, Math.round(span)) + t - start,
    text: title,
    style,
    transform: { y: { value: COVER_Y[cover.position], keyframes: [] } },
  })
  const track: Track = {
    id: COVER_TRACK_ID,
    kind: 'text',
    name: 'Cover',
    muted: false,
    hidden: false,
    locked: true,
    clips: [clip],
  }
  out.tracks.push(track)
  return out
}
