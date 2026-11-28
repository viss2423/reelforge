/** Types for formats.mjs (used by the server's tests). */
import type { TemplatePreset } from '../../packages/core/src/index.ts'

export interface FormatSlotSpec {
  beats: number
  kind?: 'video' | 'image' | 'any'
  t?: string
  text?: string
  preset?: string
  fx?: string[]
  filter?: string
  speed?: number
}
export interface FormatSpec {
  id: string
  name: string
  description: string
  tags: string[]
  score: number
  bpm: number
  expiresAt: string
  music: string
  captionStyle?: string
  slots: FormatSlotSpec[]
}
export declare const FORMATS: FormatSpec[]
export declare function beatsUs(beats: number, bpm: number): number
export declare function compileFormat(f: FormatSpec): TemplatePreset
