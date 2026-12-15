/**
 * Pinned, checksum-verified downloads. Nothing here is fetched at runtime except
 * the exact URLs below, and only after the user confirms. Every file is verified
 * against its SHA-256 before it is used.
 */
import path from "node:path"
import type { PlatformKey } from "./platform.ts"

// ---------------------------------------------------------------------------
// Speech engine: sherpa-onnx (Apache-2.0, https://github.com/k2-fsa/sherpa-onnx)
// Shipped as two Python wheels (plain zip files) per platform on PyPI:
//   sherpa-onnx-bin  -> the `sherpa-onnx-offline` command-line recognizer
//   sherpa-onnx-core -> the ONNX Runtime shared library it links against
// We unzip just those two files side by side; no Python is involved.
// ---------------------------------------------------------------------------

export const RUNTIME_VERSION = "2.0.4"

export interface ZipPick {
  /** Path inside the zip. */
  readonly from: string
  /** File name inside the runtime directory. */
  readonly to: string
  readonly executable?: boolean
}

export interface RuntimeArchive {
  readonly url: string
  readonly sha256: string
  readonly size: number
  readonly picks: readonly ZipPick[]
}

const PY = "https://files.pythonhosted.org/packages"
const BIN_MAC = "sherpa_onnx_bin-2.0.4.data/data/bin/sherpa-onnx-offline"
const BIN_LINUX = BIN_MAC
const BIN_WIN = "sherpa_onnx_bin-2.0.4.data/data/Scripts/sherpa-onnx-offline.exe"

export const RUNTIME: Record<PlatformKey, readonly RuntimeArchive[]> = {
  "darwin-arm64": [
    {
      url: `${PY}/4e/d9/83250c1db04525a92cc3cc2fe09de92a2f28b8e3a1d81442b3bd4e00e1da/sherpa_onnx_bin-2.0.4-py3-none-macosx_11_0_arm64.whl`,
      sha256: "27c2da777f08037356a086182057995a109bdf064dcede5f502fd42cde2720f9",
      size: 24253379,
      picks: [{ from: BIN_MAC, to: "sherpa-onnx-offline", executable: true }],
    },
    {
      url: `${PY}/23/9b/28d6b76762ced68a3f90328b14117edece2e833f276526b4ef24a1d1197e/sherpa_onnx_core-2.0.4-py3-none-macosx_11_0_arm64.whl`,
      sha256: "e5ee190b0ec1ffb00b8bacb1b4b3aed1ad6ae4d4d16b9a4f245244cfe9c18e4a",
      size: 10553817,
      picks: [{ from: "sherpa_onnx/lib/libonnxruntime.dylib", to: "libonnxruntime.dylib" }],
    },
  ],
  "darwin-x64": [
    {
      url: `${PY}/17/2b/10025e23167b65bfca0ea074c349ae4f418d5271b133e889007f0916d5c0/sherpa_onnx_bin-2.0.4-py3-none-macosx_10_15_x86_64.whl`,
      sha256: "bc3fc1781fd26a70b3528aee9211865d8e3b1e7e81ea182766619a895874df60",
      size: 26722291,
      picks: [{ from: BIN_MAC, to: "sherpa-onnx-offline", executable: true }],
    },
    {
      url: `${PY}/45/a3/2f56430a1ee89285ff7777d340a1ea243cec3344e72d2c57b8987477fdb2/sherpa_onnx_core-2.0.4-py3-none-macosx_10_15_x86_64.whl`,
      sha256: "aa987e6d3bc75b09608cb15b77d6310f5ca68e20c0ed0fd47cf973b1b3f852ca",
      size: 11987278,
      picks: [{ from: "sherpa_onnx/lib/libonnxruntime.dylib", to: "libonnxruntime.dylib" }],
    },
  ],
  "win32-x64": [
    {
      url: `${PY}/5e/bf/f3b28c07d853841d163e5e9a4b4b8fbdf12fae46ac27709b1830ad52ab0b/sherpa_onnx_bin-2.0.4-py3-none-win_amd64.whl`,
      sha256: "9e5f3b53046bcc065a6ea8bd8624b754515b2b7a43c94c66616df0c15488ba3d",
      size: 28743711,
      picks: [{ from: BIN_WIN, to: "sherpa-onnx-offline.exe", executable: true }],
    },
    {
      url: `${PY}/17/1c/c257f40d17c228c627961f7d65fbb2aa4397c7393cb6779b99eeb32f9947/sherpa_onnx_core-2.0.4-py3-none-win_amd64.whl`,
      sha256: "c4ae7a06bedc35b52f1278c2dbddd5d33758ae0573a11357bcf87577c8502574",
      size: 18346926,
      picks: [{ from: "sherpa_onnx/lib/onnxruntime.dll", to: "onnxruntime.dll" }],
    },
  ],
  "win32-arm64": [
    {
      url: `${PY}/39/02/8d29ce9cc0fe1946198fe92bb2a49ce74958e8bb47ec8f1a9205bf0c8cbc/sherpa_onnx_bin-2.0.4-py3-none-win_arm64.whl`,
      sha256: "39e09427a7c6d46f106fc67ec92381a6fec620d6b564151f680646ffb23f5923",
      size: 26779756,
      picks: [{ from: BIN_WIN, to: "sherpa-onnx-offline.exe", executable: true }],
    },
    {
      url: `${PY}/3c/de/545af9003993f8e0ba6b282c35dfe3c239e9527a8641ee48c0a28ac8da17/sherpa_onnx_core-2.0.4-py3-none-win_arm64.whl`,
      sha256: "426811f4dccde002b962a422e4baa77e17f4089f3eac018621fc0d8701244d43",
      size: 17480540,
      picks: [{ from: "sherpa_onnx/lib/onnxruntime.dll", to: "onnxruntime.dll" }],
    },
  ],
  "linux-x64": [
    {
      url: `${PY}/5f/40/d38c70d2564bc5b272c615e4d5bb1de6b14870ec7833ea5b4cfcf3f0ae69/sherpa_onnx_bin-2.0.4-py3-none-manylinux2014_x86_64.whl`,
      sha256: "6d833cf1226f5686b4a885eb22c774b9ed2c5b708b37cc02fb0e8f6e4219de0e",
      size: 36862472,
      picks: [{ from: BIN_LINUX, to: "sherpa-onnx-offline", executable: true }],
    },
    {
      url: `${PY}/eb/49/72fc824414b42d3f0729f9b6ed7f43c1c506b085b0f927f6217ebcbe6c02/sherpa_onnx_core-2.0.4-py3-none-manylinux2014_x86_64.whl`,
      sha256: "085a997fd0d12f1b0dcc98c72dfeed8127be31d88399fb28122c524cb4585698",
      size: 11797675,
      picks: [{ from: "sherpa_onnx/lib/libonnxruntime.so", to: "libonnxruntime.so" }],
    },
  ],
  "linux-arm64": [
    {
      url: `${PY}/eb/2a/2c7bef00b1407553d2213ea07e4df44866533a6bebf686bd599f585311d6/sherpa_onnx_bin-2.0.4-py3-none-manylinux2014_aarch64.whl`,
      sha256: "dfdfc0796c477b4354e8fef0a859b68394b2e95e7491d2174eb73078be5d843e",
      size: 34916436,
      picks: [{ from: BIN_LINUX, to: "sherpa-onnx-offline", executable: true }],
    },
    {
      url: `${PY}/5a/70/2f2e7e829a55e445dd63ab1833e4fdb7853f22eb35d165dff7175356ffec/sherpa_onnx_core-2.0.4-py3-none-manylinux2014_aarch64.whl`,
      sha256: "a3660eb06de68740740877fc9362ef871f2ea37f9bc4b9daf1b6309f5ede54a0",
      size: 14456127,
      picks: [{ from: "sherpa_onnx/lib/libonnxruntime.so", to: "libonnxruntime.so" }],
    },
  ],
}

// ---------------------------------------------------------------------------
// Speech models. Individual files at pinned Hugging Face revisions.
// ---------------------------------------------------------------------------

export type ModelKind = "nemo_transducer" | "moonshine" | "whisper" | "sense_voice"

export interface ModelFile {
  readonly name: string
  readonly size: number
  readonly sha256: string
}

export interface LanguageOption {
  readonly code: string
  readonly name: string
}

export interface ModelDef {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly languages: string
  readonly kind: ModelKind
  readonly repo: string
  readonly revision: string
  readonly files: readonly ModelFile[]
  /** Longest single piece of audio the model should be fed; longer audio is split at pauses. */
  readonly maxChunkSec: number
  /** Languages the user may pin. Empty means the model detects the language by itself. */
  readonly languageOptions: readonly LanguageOption[]
  readonly speed: string
  readonly recommended?: boolean
}

const WHISPER_LANGUAGES: readonly LanguageOption[] = [
  { code: "auto", name: "Auto-detect" },
  { code: "en", name: "English" },
  { code: "hi", name: "Hindi" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "it", name: "Italian" },
  { code: "pt", name: "Portuguese" },
  { code: "nl", name: "Dutch" },
  { code: "ru", name: "Russian" },
  { code: "uk", name: "Ukrainian" },
  { code: "pl", name: "Polish" },
  { code: "tr", name: "Turkish" },
  { code: "ar", name: "Arabic" },
  { code: "fa", name: "Persian" },
  { code: "ur", name: "Urdu" },
  { code: "bn", name: "Bengali" },
  { code: "ta", name: "Tamil" },
  { code: "te", name: "Telugu" },
  { code: "mr", name: "Marathi" },
  { code: "gu", name: "Gujarati" },
  { code: "kn", name: "Kannada" },
  { code: "ml", name: "Malayalam" },
  { code: "pa", name: "Punjabi" },
  { code: "zh", name: "Chinese" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "vi", name: "Vietnamese" },
  { code: "th", name: "Thai" },
  { code: "id", name: "Indonesian" },
  { code: "ms", name: "Malay" },
  { code: "sv", name: "Swedish" },
  { code: "da", name: "Danish" },
  { code: "no", name: "Norwegian" },
  { code: "fi", name: "Finnish" },
  { code: "cs", name: "Czech" },
  { code: "el", name: "Greek" },
  { code: "he", name: "Hebrew" },
  { code: "hu", name: "Hungarian" },
  { code: "ro", name: "Romanian" },
]

const WHISPER_TOKENS_SHA = "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126"
const MOONSHINE_TOKENS_SHA = "2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049"

export const MODELS: readonly ModelDef[] = [
  {
    id: "parakeet-v3",
    name: "Parakeet TDT 0.6B v3",
    summary: "Best accuracy. Punctuation & capitalisation, auto language detection.",
    languages: "English + 24 European languages",
    kind: "nemo_transducer",
    repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    revision: "47ae16ffe8296c615b38407145d645adf5f9e8c0",
    files: [
      { name: "encoder.int8.onnx", size: 653312901, sha256: "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8" },
      { name: "decoder.int8.onnx", size: 11845274, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5" },
      { name: "joiner.int8.onnx", size: 6355277, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98" },
      { name: "tokens.txt", size: 93939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    ],
    maxChunkSec: 60,
    languageOptions: [],
    speed: "fast",
    recommended: true,
  },
  {
    id: "moonshine-base-en",
    name: "Moonshine Base (English)",
    summary: "Very fast and light. Great on older laptops.",
    languages: "English",
    kind: "moonshine",
    repo: "csukuangfj2/sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
    revision: "8f4d6c58c03d40bcea40043bb7120a878f2bbef6",
    files: [
      { name: "encoder_model.ort", size: 31326816, sha256: "7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf" },
      { name: "decoder_model_merged.ort", size: 109424400, sha256: "d9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d" },
      { name: "tokens.txt", size: 549350, sha256: MOONSHINE_TOKENS_SHA },
    ],
    maxChunkSec: 30,
    languageOptions: [],
    speed: "fastest",
  },
  {
    id: "moonshine-tiny-en",
    name: "Moonshine Tiny (English)",
    summary: "Smallest download. Lower accuracy.",
    languages: "English",
    kind: "moonshine",
    repo: "csukuangfj2/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27",
    revision: "d1e6c30921780b8508d04b492dfb3ce8a51605d4",
    files: [
      { name: "encoder_model.ort", size: 13281600, sha256: "94e90a4654fc45cdfedb77c4c08e1739f48862998e58fada384b25118134f221" },
      { name: "decoder_model_merged.ort", size: 30412256, sha256: "cf524c4862d36e9e5ab032eddc73637efd822d70e868ac575cf1a46e1e4708a0" },
      { name: "tokens.txt", size: 549350, sha256: MOONSHINE_TOKENS_SHA },
    ],
    maxChunkSec: 30,
    languageOptions: [],
    speed: "fastest",
  },
  {
    id: "whisper-small",
    name: "Whisper Small (multilingual)",
    summary: "99 languages incl. Hindi, Arabic, Chinese. Slower on CPU.",
    languages: "99 languages",
    kind: "whisper",
    repo: "csukuangfj/sherpa-onnx-whisper-small",
    revision: "8f3c18b358db4d1f2fc1eae49d75cd20989e4309",
    files: [
      { name: "small-encoder.int8.onnx", size: 112442483, sha256: "4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9" },
      { name: "small-decoder.int8.onnx", size: 262226114, sha256: "acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee" },
      { name: "small-tokens.txt", size: 816730, sha256: WHISPER_TOKENS_SHA },
    ],
    maxChunkSec: 28,
    languageOptions: WHISPER_LANGUAGES,
    speed: "slow",
  },
  {
    id: "whisper-turbo",
    name: "Whisper Large-v3 Turbo (multilingual)",
    summary: "Most accurate multilingual model. Large download; best on fast CPUs.",
    languages: "99 languages",
    kind: "whisper",
    repo: "csukuangfj/sherpa-onnx-whisper-turbo",
    revision: "2ca6ff69fc878651b770880507669577ac41c2ff",
    files: [
      { name: "turbo-encoder.int8.onnx", size: 674716297, sha256: "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b" },
      { name: "turbo-decoder.int8.onnx", size: 361080764, sha256: "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547" },
      { name: "turbo-tokens.txt", size: 816730, sha256: WHISPER_TOKENS_SHA },
    ],
    maxChunkSec: 28,
    languageOptions: WHISPER_LANGUAGES,
    speed: "slowest",
  },
  {
    id: "sensevoice",
    name: "SenseVoice Small",
    summary: "Chinese, Cantonese, Japanese, Korean and English.",
    languages: "zh · yue · ja · ko · en",
    kind: "sense_voice",
    repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09",
    revision: "355f4d4884d8afd08aef04b9007a8556d7b463b2",
    files: [
      { name: "model.int8.onnx", size: 237115547, sha256: "12ca1a2ae7ecf3e0019ef2822307ee0b5cadc9196569e379b4c4026f8205276d" },
      { name: "tokens.txt", size: 315894, sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" },
    ],
    maxChunkSec: 30,
    languageOptions: [
      { code: "auto", name: "Auto-detect" },
      { code: "zh", name: "Chinese (Mandarin)" },
      { code: "yue", name: "Cantonese" },
      { code: "ja", name: "Japanese" },
      { code: "ko", name: "Korean" },
      { code: "en", name: "English" },
    ],
    speed: "fast",
  },
]

export const DEFAULT_MODEL_ID = "parakeet-v3"

export function findModel(id: string): ModelDef | undefined {
  return MODELS.find((model) => model.id === id)
}

export function modelBytes(model: ModelDef): number {
  return model.files.reduce((sum, file) => sum + file.size, 0)
}

export function modelFileUrl(model: ModelDef, file: ModelFile): string {
  return `https://huggingface.co/${model.repo}/resolve/${model.revision}/${file.name}`
}

export function runtimeBytes(key: PlatformKey): number {
  return RUNTIME[key].reduce((sum, archive) => sum + archive.size, 0)
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`
  return `${bytes} B`
}

/** Command-line arguments that point sherpa-onnx-offline at a model directory. */
export function modelArgs(model: ModelDef, dir: string, language: string): string[] {
  const f = (name: string) => path.join(dir, name)
  const lang = language && language !== "auto" ? language : ""
  switch (model.kind) {
    case "nemo_transducer":
      return [
        `--encoder=${f("encoder.int8.onnx")}`,
        `--decoder=${f("decoder.int8.onnx")}`,
        `--joiner=${f("joiner.int8.onnx")}`,
        `--tokens=${f("tokens.txt")}`,
        "--model-type=nemo_transducer",
      ]
    case "moonshine":
      return [
        `--moonshine-encoder=${f("encoder_model.ort")}`,
        `--moonshine-merged-decoder=${f("decoder_model_merged.ort")}`,
        `--tokens=${f("tokens.txt")}`,
      ]
    case "whisper": {
      const prefix = model.files[0]!.name.split("-")[0]!
      return [
        `--whisper-encoder=${f(`${prefix}-encoder.int8.onnx`)}`,
        `--whisper-decoder=${f(`${prefix}-decoder.int8.onnx`)}`,
        `--tokens=${f(`${prefix}-tokens.txt`)}`,
        "--model-type=whisper",
        "--whisper-task=transcribe",
        `--whisper-language=${lang}`,
      ]
    }
    case "sense_voice":
      return [
        `--sense-voice-model=${f("model.int8.onnx")}`,
        `--tokens=${f("tokens.txt")}`,
        "--sense-voice-use-itn=1",
        `--sense-voice-language=${lang || "auto"}`,
      ]
  }
}
