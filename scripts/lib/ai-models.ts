/**
 * Neural models for beat tracking and smarter auto-reframe, downloaded by `pnpm bootstrap`
 * into <data>/models/<area>/. URLs are pinned to a repository commit and every file is
 * SHA-256 verified. All weights are MIT or Apache-2.0 (see the module READMEs).
 *
 * - beats/    Beat This! small (JKU Linz, MIT) + its torchaudio mel filterbank
 * - objects/  D-FINE small, COCO (Apache-2.0): person and salient-object detection
 * - saliency/ U²-Netp (Apache-2.0): salient-region fallback for shots without subjects
 * - shots/    TransNetV2 (MIT, Souček & Lokoč): shot-boundary detection (cuts, dissolves, fades)
 * - denoise/  DeepFilterNet3 (MIT OR Apache-2.0, Schröter et al.): "Clean voice" speech
 *             enhancement; the official ONNX archive, extracted and verified per file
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

/** TinyCLIP ViT-8M/16 + text 3M, YFCC15M (MIT). CPU-only scene routing. */
export const SCENE_MODEL: PinnedFile = {
  id: 'tinyclip-int8',
  url:
    HF +
    '/onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX/resolve/9463a9c508a344c837ffefe9d724f3827bf2dc79/onnx/model_quantized.onnx',
  sha256: '10921310ddef06557ec1598d1260470a0a4db53f70ffe0deb60b946dcad6d27a',
  size: 24281512,
  dest: 'models/scene/tinyclip-int8.onnx',
  description: 'TinyCLIP (MIT) — visual context for Auto edit',
}

/** SigLIP 2 base/16 224, image half, 8 bit (Apache-2.0): what a picture shows and feels like. */
export const PICTURE_MODEL: PinnedFile = {
  id: 'siglip2-base-int8',
  url: `${HF}/onnx-community/siglip2-base-patch16-224-ONNX/resolve/dedd1e35000301332db9d8d769b3c0f9d5af72ad/onnx/vision_model_quantized.onnx`,
  sha256: '5f2b401c1a4fc095702a5d45348e17ad46c4f87064085365b43c6e8eaa5c0070',
  size: 94_553_333,
  dest: 'models/picture/siglip2-base-int8.onnx',
  description: 'SigLIP 2 base (Apache-2.0, Google) — reads pictures for the idea of an edit',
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

/** TransNetV2 ONNX export (elya5/transnetv2, MIT; weights from soCzech/TransNetV2). */
export const SHOT_MODEL: PinnedFile = {
  id: 'transnetv2',
  url: `${HF}/elya5/transnetv2/resolve/e1cfcb717af91e41ffb84b5fd851505682c576ee/transnetv2.onnx`,
  sha256: 'c4d54a682bace32f25136ef83ca2c9d403e8f8193775efeb995172a0d95a8e0c',
  size: 31_250_929,
  dest: 'models/shots/transnetv2.onnx',
  description: 'TransNetV2 — shot-boundary detection: cuts, dissolves, fades (MIT)',
}

/**
 * DeepFilterNet3 official ONNX export (Rikorose/DeepFilterNet, models/DeepFilterNet3_onnx.tar.gz
 * at a pinned commit; MIT OR Apache-2.0). The archive is kept so re-runs are cached.
 */
export const DENOISE_MODEL: PinnedFile = {
  id: 'deepfilternet3',
  url: 'https://raw.githubusercontent.com/Rikorose/DeepFilterNet/d375b2d8309e0935d165700c91da9de862a99c31/models/DeepFilterNet3_onnx.tar.gz',
  sha256: 'c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616',
  size: 7_983_136,
  dest: 'models/denoise/DeepFilterNet3_onnx.tar.gz',
  description: 'DeepFilterNet3 — Clean voice speech enhancement (MIT OR Apache-2.0)',
  extract: {
    dir: 'models/denoise/deepfilternet3',
    files: {
      'tmp/export/enc.onnx': '7c5399d3da8a50ebef1c1a0ae421b33376aa5e45d0e92df16da7e83c9c131916',
      'tmp/export/erb_dec.onnx': 'ab669a1d10afe20911728b33053a452071042317a90581092b325da7b2f9d895',
      'tmp/export/df_dec.onnx': '23114ce3b0f6464b763ee62f7bb8aab6b2a129a21eabd5bcfe59413db05f278a',
      'tmp/export/config.ini': '415eb925d44990d938fb739f514aa3662c1ec0ea836cff044fa1291b82cb4290',
    },
  },
}

/** Everything this module installs, in download order. */
export const AI_MODELS: readonly PinnedFile[] = [
  BEAT_MODEL,
  BEAT_FILTERBANK,
  OBJECT_MODEL,
  SCENE_MODEL,
  PICTURE_MODEL,
  SALIENCY_MODEL,
  SHOT_MODEL,
  DENOISE_MODEL,
  ...PARAKEET_MODELS,
]
