/**
 * Speech-recognition benchmark: the real `transcribe` job on audio files, per backend.
 *
 *   node apps/server/bench/asr.ts <audio> [reference.txt] [more pairs…]
 *   node apps/server/bench/asr.ts --sapi            (English SAPI speech, ~2.5 min, + onsets)
 *
 * Env: BACKENDS (default `parakeet,hybrid`), LANGUAGE (default auto), DATA (~/.reelforge).
 * Prints wall time, realtime factor, seconds per minute of audio, WER against the
 * reference (when given) and, for SAPI speech, onset MAE.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Word } from '@reelforge/core'
import { createTranscribeJob, type TranscribeResult } from '../src/ai/transcribe/index.ts'
import { EVAL_SET } from '../test/ai/fixtures/llm-transcripts.ts'
import { addAssetFile, makeAsset, makeContext, makePaths, MemoryStore } from '../test/ai/helpers.ts'

const norm = (w: string): string =>
  w
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]/gu, '')

/** Word error rate (Levenshtein over normalised words). */
export const wer = (ref: readonly string[], hyp: readonly string[]): number => {
  const r = ref.map(norm).filter(Boolean)
  const h = hyp.map(norm).filter(Boolean)
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j)
  for (let i = 1; i <= r.length; i++) {
    const cur = [i]
    for (let j = 1; j <= h.length; j++)
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (r[i - 1] === h[j - 1] ? 0 : 1),
      )
    prev = cur
  }
  return r.length ? prev[h.length]! / r.length : 0
}

interface Mark {
  t: number
  w: string
}

const sapi = (text: string, out: string): Mark[] => {
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$marks = New-Object System.Collections.ArrayList',
    '$s.add_SpeakProgress({ param($o, $e) [void]$marks.Add(@{ t = $e.AudioPosition.TotalMilliseconds; w = $e.Text }) })',
    '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    '$s.SetOutputToWaveFile($env:RF_TTS_OUT, $fmt)',
    '$s.Speak($env:RF_TTS_TEXT)',
    '$s.Dispose()',
    'ConvertTo-Json -Compress -InputObject $marks.ToArray()',
  ].join('; ')
  const json = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      env: { ...process.env, RF_TTS_TEXT: text, RF_TTS_OUT: out },
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 64 << 20,
    },
  )
  return (JSON.parse(json) as Mark[]).map((m) => ({ t: Math.round(m.t * 1000), w: m.w }))
}

const onsetMae = (
  words: readonly Word[],
  marks: readonly Mark[],
): { mae: number; matched: number } => {
  let j = 0
  let sum = 0
  let matched = 0
  for (const w of words) {
    const n = norm(w.text)
    for (let k = j; k < Math.min(marks.length, j + 8); k++) {
      if (norm(marks[k]!.w) === n) {
        sum += Math.abs(w.start - marks[k]!.t)
        matched++
        j = k + 1
        break
      }
    }
  }
  return { mae: matched ? sum / matched : Infinity, matched }
}

const ffprobeDuration = (file: string): number => {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' },
  )
  return Math.round(Number(out.trim()) * 1_000_000)
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'rf-asr-bench-'))
const paths = makePaths(tmp)
const store = new MemoryStore()
const job = createTranscribeJob()
const backends = (process.env.BACKENDS ?? 'parakeet,hybrid').split(',')

const inputs: Array<{ file: string; ref?: string; marks?: Mark[] }> = []
const args = process.argv.slice(2)
if (args[0] === '--sapi') {
  const en = EVAL_SET.filter((t) => t.language === 'en')
  const reps = Number(process.env.SAPI_REPEAT ?? 3)
  const text = Array.from({ length: reps }, () => en)
    .flat()
    .flatMap((t) => t.sentences)
    .join(' ')
  const wav = path.join(tmp, 'sapi.wav')
  inputs.push({ file: wav, ref: text, marks: sapi(text, wav) })
} else {
  for (let i = 0; i < args.length; i++) {
    const file = args[i]!
    const next = args[i + 1]
    const ref = next?.endsWith('.txt') ? readFileSync(next, 'utf8') : undefined
    if (ref) i++
    inputs.push({ file, ...(ref ? { ref } : {}) })
  }
}

for (const [n, input] of inputs.entries()) {
  const id = `a${n}`
  const duration = ffprobeDuration(input.file)
  const ext = path.extname(input.file)
  addAssetFile(
    paths,
    store,
    makeAsset(id, `in${ext}`, { kind: 'audio', hasVideo: false, duration }),
    input.file,
  )
  for (const backend of backends) {
    const ctx = makeContext(
      'transcribe',
      { assetId: id, backend, language: process.env.LANGUAGE ?? 'auto' },
      paths,
      store,
    )
    const s = performance.now()
    try {
      const r = (await job.handler(ctx)) as TranscribeResult
      const ms = performance.now() - s
      if (process.env.DUMP && input.marks) {
        for (const [k, w] of r.words.slice(0, 120).entries()) {
          const m = input.marks[k]
          console.log(
            `  ${String(k).padStart(3)} ${w.text.padEnd(14)} ${(w.start / 1e6).toFixed(2)}  | ${(m?.w ?? '').padEnd(14)} ${((m?.t ?? 0) / 1e6).toFixed(2)}`,
          )
        }
      }
      const mins = duration / 60e6
      const line = [
        path.basename(input.file).padEnd(24),
        backend.padEnd(9),
        `${(ms / 1000).toFixed(1)} s`,
        `RTF ${r.realtimeFactor}`,
        `${(ms / 1000 / mins).toFixed(1)} s/min`,
        `lang ${r.language}`,
        `words ${r.words.length}`,
        input.ref
          ? `WER ${(
              wer(
                input.ref.split(/\s+/),
                r.words.map((w) => w.text),
              ) * 100
            ).toFixed(1)}%`
          : '',
        input.marks
          ? (() => {
              const o = onsetMae(r.words, input.marks)
              return `onset MAE ${(o.mae / 1000).toFixed(0)} ms (${o.matched})`
            })()
          : '',
        r.fallback ? `fallback=${r.fallback}` : '',
      ]
      console.log(line.filter(Boolean).join('  '))
      console.log(
        '   ',
        r.words
          .slice(0, 25)
          .map((w) => w.text)
          .join(' '),
      )
    } catch (err) {
      console.log(path.basename(input.file), backend, 'ERROR', (err as Error).message)
    }
  }
}
rmSync(tmp, { recursive: true, force: true })
