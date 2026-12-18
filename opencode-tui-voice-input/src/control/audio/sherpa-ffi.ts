/**
 * Bun FFI binding to the sherpa-onnx C API (`libsherpa-onnx-c-api`, from the sherpa_onnx_core 2.0.4 wheel).
 *
 * Loaded only inside the worker process (worker.ts), never in the TUI: a native crash then takes down the
 * worker, not OpenCode. Audio goes in as Float32Array pointers, so nothing touches disk.
 *
 * Struct offsets match c-api.h of sherpa-onnx 2.0.4 on 64-bit targets (pointers 8 bytes, int32/float 4).
 * Verified on darwin-arm64; Windows x64 uses the same layout for these types. If RUNTIME_VERSION changes, re-verify against the new header.
 */
import { CString, dlopen, FFIType, ptr, type Pointer } from "bun:ffi"
import type { AsrConfig, KwsConfig } from "./protocol.ts"

export interface KwsHit {
  readonly keyword: string
}

export function loadSherpa(libPath: string) {
  const lib = dlopen(libPath, {
    SherpaOnnxGetVersionStr: { args: [], returns: FFIType.ptr },
    SherpaOnnxCreateKeywordSpotter: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyKeywordSpotter: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxCreateKeywordStream: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyOnlineStream: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxOnlineStreamAcceptWaveform: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.void },
    SherpaOnnxIsKeywordStreamReady: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    SherpaOnnxDecodeKeywordStream: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    SherpaOnnxResetKeywordStream: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    SherpaOnnxGetKeywordResultAsJson: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxFreeKeywordResultJson: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxCreateOfflineRecognizer: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyOfflineRecognizer: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxCreateOfflineStream: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyOfflineStream: { args: [FFIType.ptr], returns: FFIType.void },
    SherpaOnnxAcceptWaveformOffline: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.void },
    SherpaOnnxDecodeOfflineStream: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    SherpaOnnxGetOfflineStreamResultAsJson: { args: [FFIType.ptr], returns: FFIType.ptr },
    SherpaOnnxDestroyOfflineStreamResultJson: { args: [FFIType.ptr], returns: FFIType.void },
  })
  const s = lib.symbols

  // C strings referenced by config structs must outlive the create call; keep them for the object's lifetime.
  const cstrings = new Map<string, Uint8Array>()
  const cstr = (value: string): bigint => {
    const buf = cstrings.get(value) ?? new TextEncoder().encode(`${value}\0`)
    cstrings.set(value, buf)
    return BigInt(ptr(buf))
  }

  function version(): string {
    const p = s.SherpaOnnxGetVersionStr()
    return p ? new CString(p).toString() : "unknown"
  }

  function createKeywordSpotter(cfg: KwsConfig): Pointer {
    const raw = new Uint8Array(192) // sizeof(SherpaOnnxKeywordSpotterConfig)
    const dv = new DataView(raw.buffer)
    dv.setInt32(0, 16000, true) // feat_config.sample_rate
    dv.setInt32(4, 80, true) // feat_config.feature_dim
    dv.setBigUint64(8, cstr(cfg.encoder), true) // model_config.transducer.encoder
    dv.setBigUint64(16, cstr(cfg.decoder), true)
    dv.setBigUint64(24, cstr(cfg.joiner), true)
    dv.setBigUint64(56, cstr(cfg.tokens), true) // model_config.tokens
    dv.setInt32(64, 1, true) // model_config.num_threads
    dv.setBigUint64(72, cstr("cpu"), true) // model_config.provider
    dv.setInt32(80, 0, true) // model_config.debug
    dv.setBigUint64(88, cstr("zipformer2"), true) // model_config.model_type
    dv.setInt32(152, cfg.maxActivePaths, true)
    dv.setInt32(156, 1, true) // num_trailing_blanks
    dv.setFloat32(160, cfg.score, true)
    dv.setFloat32(164, cfg.threshold, true)
    const kw = new TextEncoder().encode(`${cfg.keywords}\0`)
    cstrings.set(cfg.keywords, kw)
    dv.setBigUint64(176, BigInt(ptr(kw)), true) // keywords_buf
    dv.setInt32(184, kw.byteLength - 1, true) // keywords_buf_size
    const spotter = s.SherpaOnnxCreateKeywordSpotter(ptr(raw)) as Pointer | null
    if (!spotter) throw new Error("Could not start the wake word engine (keyword spotter returned NULL).")
    return spotter
  }

  function createKeywordStream(spotter: Pointer): Pointer {
    const stream = s.SherpaOnnxCreateKeywordStream(spotter) as Pointer | null
    if (!stream) throw new Error("Could not create the wake word stream.")
    return stream
  }

  function acceptWaveform(stream: Pointer, samples: Float32Array): void {
    s.SherpaOnnxOnlineStreamAcceptWaveform(stream, 16000, ptr(samples), samples.length)
  }

  function pollKeywords(spotter: Pointer, stream: Pointer): KwsHit[] {
    const hits: KwsHit[] = []
    while (s.SherpaOnnxIsKeywordStreamReady(spotter, stream) === 1) {
      s.SherpaOnnxDecodeKeywordStream(spotter, stream)
      const json = s.SherpaOnnxGetKeywordResultAsJson(spotter, stream)
      if (!json) continue
      const raw = new CString(json).toString()
      s.SherpaOnnxFreeKeywordResultJson(json)
      const parsed = JSON.parse(raw) as { keyword?: string }
      if (parsed.keyword) {
        hits.push({ keyword: parsed.keyword })
        s.SherpaOnnxResetKeywordStream(spotter, stream)
      }
    }
    return hits
  }

  function createOfflineRecognizer(cfg: AsrConfig): Pointer {
    const raw = new Uint8Array(640) // sizeof(SherpaOnnxOfflineRecognizerConfig)
    const dv = new DataView(raw.buffer)
    dv.setInt32(0, 16000, true)
    dv.setInt32(4, 80, true)
    if (cfg.kind === "nemo_transducer") {
      dv.setBigUint64(8, cstr(cfg.encoder), true) // model_config.transducer.encoder
      dv.setBigUint64(16, cstr(cfg.decoder), true)
      dv.setBigUint64(24, cstr(cfg.joiner), true)
      dv.setBigUint64(128, cstr("nemo_transducer"), true) // model_config.model_type
    } else if (cfg.kind === "whisper") {
      dv.setBigUint64(48, cstr(cfg.encoder), true)
      dv.setBigUint64(56, cstr(cfg.decoder), true)
      dv.setBigUint64(64, cstr("en"), true)
      dv.setBigUint64(72, cstr("transcribe"), true)
      dv.setBigUint64(128, cstr("whisper"), true)
    } else if (cfg.kind === "sense_voice") {
      dv.setBigUint64(160, cstr(cfg.model), true)
      dv.setBigUint64(168, cstr("en"), true)
      dv.setInt32(176, 1, true)
    } else {
      dv.setBigUint64(192, cstr(cfg.encoder), true) // model_config.moonshine.encoder
      dv.setBigUint64(216, cstr(cfg.mergedDecoder), true) // model_config.moonshine.merged_decoder
    }
    dv.setBigUint64(104, cstr(cfg.tokens), true) // model_config.tokens
    dv.setInt32(112, Math.max(1, cfg.threads), true) // model_config.num_threads
    dv.setInt32(116, 0, true) // model_config.debug
    dv.setBigUint64(120, cstr("cpu"), true) // model_config.provider
    dv.setBigUint64(544, cstr("greedy_search"), true) // decoding_method
    const rec = s.SherpaOnnxCreateOfflineRecognizer(ptr(raw)) as Pointer | null
    if (!rec) throw new Error(`Could not load the ${cfg.kind} speech model.`)
    return rec
  }

  function decode(rec: Pointer, samples: Float32Array): string {
    if (samples.length === 0) return ""
    const stream = s.SherpaOnnxCreateOfflineStream(rec)
    if (!stream) throw new Error("Could not create a recognition stream.")
    try {
      s.SherpaOnnxAcceptWaveformOffline(stream, 16000, ptr(samples), samples.length)
      s.SherpaOnnxDecodeOfflineStream(rec, stream)
      const json = s.SherpaOnnxGetOfflineStreamResultAsJson(stream)
      if (!json) return ""
      const raw = new CString(json).toString()
      s.SherpaOnnxDestroyOfflineStreamResultJson(json)
      return String((JSON.parse(raw) as { text?: unknown }).text ?? "")
    } finally {
      s.SherpaOnnxDestroyOfflineStream(stream)
    }
  }

  return {
    version,
    createKeywordSpotter,
    createKeywordStream,
    acceptWaveform,
    pollKeywords,
    destroyKeywordSpotter: (p: Pointer) => s.SherpaOnnxDestroyKeywordSpotter(p),
    destroyStream: (p: Pointer) => s.SherpaOnnxDestroyOnlineStream(p),
    createOfflineRecognizer,
    destroyOfflineRecognizer: (p: Pointer) => s.SherpaOnnxDestroyOfflineRecognizer(p),
    decode,
    close: () => lib.close(),
  }
}

export type Sherpa = ReturnType<typeof loadSherpa>
