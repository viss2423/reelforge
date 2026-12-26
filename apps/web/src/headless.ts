/**
 * The parts of the app the host runs too: the editor store and Auto edit, so that a reel is
 * finished by the same code when the phone is put away. Everything reached from here has to
 * load in plain Node: relative imports, no React, no page, no storage at import time.
 */
export { createEditorStore, type EditorStoreApi } from './state/editorStore.ts'
export { isAbortError, sleep } from './lib/backoff.ts'
export {
  applyAutoEdit,
  autoEdit,
  AUTO_EDIT_LABEL,
  type AutoEditDeps,
  type AutoEditOptions,
  type AutoEditResult,
} from './editor/panels/ai/autoedit/flow.ts'
export { layOutReel, type ProReelOptions } from './editor/panels/ai/autoedit/song.ts'
export {
  IDEAS_KEY,
  musicOver,
  RECENT_KEY,
  rememberIdea,
  rememberIn,
  trendsOver,
  type Memory,
  type MusicPort,
  type Request,
} from './editor/panels/ai/autoedit/ports.ts'
export { worthCutting } from './editor/panels/ai/autoedit/worthCutting.ts'
export { isEdited } from './editor/panels/ai/autoedit/flow.ts'
export { describeFrame, type Footage } from './editor/panels/ai/autoedit/visual.ts'
export { activeConcept } from './editor/panels/ai/autoedit/creative.ts'
export type { FlowContext } from './editor/panels/ai/flows.ts'
export type { JobDeps, JobInput } from './editor/panels/ai/jobs.ts'
