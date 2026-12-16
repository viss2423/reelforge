# ReelForge editing benchmark

16 December 2026 · Source review of ReelForge at `7ae90b4` and first-party product pages.
The comparison covers personal, vertical editing. Vendor pages describe available workflows.
They do not establish speed, reliability or output quality. No competitor was timed or ranked.

## What to test first

These are proposed acceptance checks. They are not measured results.

1. **Keep the picture during edits.** Extend the held-photo check in
   [chat-session.spec.ts](../apps/web/e2e/chat-session.spec.ts) to moving footage. Use numbered,
   brightly coloured frames with a simultaneous flash and click every second. Cross 20 cuts,
   scrub backwards, change music, edit through chat, then undo while playing. Delay the next
   proxy fetch for two seconds. Require zero unintended black frames, no playhead or audio
   advance past a stalled picture and correct frame order on recovery. A held image alone
   cannot prove recovery. Repeat after backgrounding a phone and reopening the project.
2. **Measure the wait.** On the target phone and desktop, record cold first picture, warm seek
   to correct frame and edit to visible result separately from AI job duration. Run 30 warm
   operations at a fixed network speed. Start with a 95th-percentile target of 200 ms for warm
   seeks and 100 ms for local trim feedback. Report device, network, codec, proxy status and
   quality level from [adaptive rendering](../apps/web/src/preview/quality.ts) alongside times.
3. **Match the sound of the export.** At the reviewed revision, [preview voices](../apps/web/src/preview/audio/voices.ts)
   map time at a fixed speed and estimate ducking from dialogue intervals. The
   [export mixer](../packages/core/src/compile/audio.ts) uses tempo segments for ramps and
   signal-driven compression. Apply a speed curve, seek into it and compare flash/click offsets
   in preview and exported MP4. Target one output frame or less. Add silence inside a dialogue
   clip and check whether music recovers in both. Verify pitch preservation separately.
4. **Protect the finished cut.** Import a rotated phone video, HDR shot, still and voice clip.
   Try two Auto Edit variants, manually trim one, correct a caption and change the song.
   Interrupt a save, reconnect, then reopen. Check the last acknowledged edit, original media,
   undo and timestamps. Export with and without music. Decode both outputs and compare duration,
   first and last pictures, voice audibility, safe-zone placement and caption timing.

## Competitive workflows worth adopting

| First-party reference                                                                                                                                                                                                                | ReelForge starting point                                                                                  | Next useful check or improvement                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Meta Edits](https://about.fb.com/news/2025/04/introducing-edits-streamlined-video-creation-app/) offers frame-accurate editing and beat-matched templates. [VN](https://www.vlognow.me/) syncs cuts to beats.                       | Beat and bar cuts, timeline snapping, templates                                                           | On a known drum track, check that markers, cuts and exported transients stay aligned after replacing the song. Preserve manual trims.            |
| [CapCut](https://www.capcut.com/tools/auto-reframe) reframes subjects. [OpusClip](https://www.opus.pro/) combines automatic and manual tracking.                                                                                     | Active-speaker and group reframing, AI shorts, transform controls                                         | Test two speakers crossing, a face leaving frame and a hard cut. Make a correction at one point and confirm neighbouring shots stay unchanged.   |
| [Final Cut Pro](https://www.apple.com/final-cut-pro/) offers transcript and visual search. [Descript](https://www.descript.com/) cuts from text and removes retakes.                                                                 | [Word selection, ripple cuts and filler removal](../apps/web/src/editor/panels/root/TranscriptPanel.tsx)  | Add phrase search with next and previous matches, audition before cutting, and one-step undo. Test repeated phrases and mixed languages.         |
| [Premiere](https://www.adobe.com/products/premiere.html) translates captions. [VEED](https://www.veed.io/tools/video-editor) combines cleanup and translation.                                                                       | [Caption translation and AI tools](../apps/web/src/editor/panels/ai/ProTools.tsx), word timing and styles | Review translated lines beside originals. Check names, line wrapping, missing glyphs and timing after deletion on a small screen and in the MP4. |
| [DaVinci Resolve](https://www.blackmagicdesign.com/products/davinciresolve/edit) edits speed curves. [KineMaster](https://www.kinemaster.com/) graphs keyframes. [InShot](https://www.inshot.com/) offers speed curves and tracking. | [Speed presets](../apps/web/src/editor/panels/sections/SpeedSection.tsx) and keyframes                    | After audio parity, allow moving individual speed points with source-frame feedback. Test a ramp split, reverse, undo and reopen.                |
| [Fairlight in Resolve](https://www.blackmagicdesign.com/products/davinciresolve/fairlight) exposes ducking depth and recovery. [Filmora](https://filmora.wondershare.com/) combines ducking, silence detection and beat sync.        | Voice enhancement, ducking and loudness normalisation                                                     | Audition a short rendered mix around the playhead before a full export. Compare a quiet speaker, a loud speaker and a music-only gap.            |

For personal use, prioritise reliable playback, reversible edits and trustworthy output before
expanding aspect ratios or adding publishing and analytics. Keep test media local.
