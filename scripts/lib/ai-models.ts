/**
 * Neural models for beat tracking and smarter auto-reframe, downloaded by `pnpm bootstrap`
 * into <data>/models/<area>/. URLs are pinned to a repository commit and every file is
 * SHA-256 verified. All weights are MIT or Apache-2.0 (see the module READMEs).
 *
 * - beats/    Beat This! small (JKU Linz, MIT) + its torchaudio mel filterbank
 * - objects/  D-FINE small, COCO (Apache-2.0): person and salient-object detection
 * - saliency/ U²-Netp (Apache-2.0): salient-region fallback for shots without subjects
 * - asr/      NVIDIA Parakeet-TDT-0.6B-v3 int8 ONNX (CC-BY-4.0, attribution in NOTICE):
 *             speech recognition for 25 European languages on the CPU
 */
import type { PinnedFile } from './manifest.ts'

const HF = 'https://huggingface.co'

/** Beat This! small0 (4.9 MB; fp32 compute), dynamic time axis. MIT. */
export const BEAT_MODEL: PinnedFile = {
  id: 'beat-this-small',
  url: `${HF}/Andremi/audioweb-models/resolve/953d0a9e46fd364860c9413ee4c7a9aa4fbcae4b/analysis/beat_this_small.onnx`,
  sha256: '6d9e1b3ebdb953b0bacf6755e6fa421e04e74709cdbe4abcc6f0e4b432c89f09',
  size: 4_915_083,
  dest: 'models/beats/beat_this_small0.onnx',
  description: 'Beat This! small — neural beat and downbeat tracker (MIT)',
}

/** torchaudio `MelScale.fb` [513, 128] float32 row-major, as shipped with the ONNX export. */
export const BEAT_FILTERBANK: PinnedFile = {
  id: 'beat-this-mel',
  url: `${HF}/musetric/beat-this-onnx/resolve/25308706dda545c0d5950065bb0604ad71bcf1f5/mel-filterbank.bin`,
  sha256: '1ee975d96f44ccf2c3bfe37825c1c1f0b089f5703c7a12a84b1f0a3bce004533',
  size: 262_656,
  dest: 'models/beats/beat_this_mel_filterbank.bin',
  description: 'Beat This! mel filterbank (MIT)',
}

/** D-FINE small, COCO: 78 % of person boxes of the large model at ~5× the speed. Apache-2.0. */
export const OBJECT_MODEL: PinnedFile = {
  id: 'dfine-s',
  url: `${HF}/onnx-community/dfine_s_coco-ONNX/resolve/a3cf03147a9b86c78475139115c8ac142577352d/onnx/model.onnx`,
  sha256: 'cd8a49a945feda6d28c6304ae8ae85c2759ba1d78a5a83a22c5ce8db82ef7238',
  size: 41_535_197,
  dest: 'models/objects/dfine_s_coco.onnx',
  description: 'D-FINE small (COCO) — person and object detector (Apache-2.0)',
}

export const SALIENCY_MODEL: PinnedFile = {
  id: 'u2netp',
  url: `${HF}/BritishWerewolf/U-2-Netp/resolve/7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8/onnx/model.onnx`,
  sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
  size: 4_574_861,
  dest: 'models/saliency/u2netp.onnx',
  description: 'U²-Netp salient-object model (Apache-2.0)',
}

/** Parakeet-TDT-0.6B-v3 int8 ONNX export (istupakov/parakeet-tdt-0.6b-v3-onnx, CC-BY-4.0). */
const PARAKEET_BASE = `${HF}/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/8f23f0c03c8761650bdb5b40aaf3e40d2c15f1ce`
const PARAKEET_DIR = 'models/asr/parakeet-tdt-0.6b-v3-int8'

export const PARAKEET_MODELS: readonly PinnedFile[] = [
  {
    id: 'parakeet-preprocessor',
    url: `${PARAKEET_BASE}/nemo128.onnx`,
    sha256: 'a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f',
    size: 139_764,
    dest: `${PARAKEET_DIR}/nemo128.onnx`,
    description: 'Parakeet mel front end (CC-BY-4.0, NVIDIA)',
  },
  {
    id: 'parakeet-decoder',
    url: `${PARAKEET_BASE}/decoder_joint-model.int8.onnx`,
    sha256: 'eea7483ee3d1a30375daedc8ed83e3960c91b098812127a0d99d1c8977667a70',
    size: 18_202_004,
    dest: `${PARAKEET_DIR}/decoder_joint-model.int8.onnx`,
    description: 'Parakeet TDT decoder + joint, int8 (CC-BY-4.0, NVIDIA)',
  },
  {
    id: 'parakeet-vocab',
    url: `${PARAKEET_BASE}/vocab.txt`,
    sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    size: 93_939,
    dest: `${PARAKEET_DIR}/vocab.txt`,
    description: 'Parakeet SentencePiece vocabulary (CC-BY-4.0, NVIDIA)',
  },
  {
    id: 'parakeet-encoder',
    url: `${PARAKEET_BASE}/encoder-model.int8.onnx`,
    sha256: '6139d2fa7e1b086097b277c7149725edbab89cc7c7ae64b23c741be4055aff09',
    size: 652_183_999,
    dest: `${PARAKEET_DIR}/encoder-model.int8.onnx`,
    description:
      'Parakeet-TDT-0.6B-v3 encoder, int8 — CPU speech recognition, 25 languages (CC-BY-4.0, NVIDIA)',
  },
]

/** Everything this module installs, in download order. */
export const AI_MODELS: readonly PinnedFile[] = [
  BEAT_MODEL,
  BEAT_FILTERBANK,
  OBJECT_MODEL,
  SALIENCY_MODEL,
  ...PARAKEET_MODELS,
]
