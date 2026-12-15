export interface InputDevice {
  /** Stable identifier passed back to the recorder. */
  readonly id: string
  readonly name: string
  readonly isDefault: boolean
}

export interface RecorderHandlers {
  /** Mono float32 samples at 16 kHz. */
  readonly onAudio: (samples: Float32Array) => void
  /** Fatal capture error after start. */
  readonly onError: (error: Error) => void
}

export interface Recorder {
  readonly backend: "native" | "ffmpeg"
  /** Resolves once audio is flowing. */
  start(handlers: RecorderHandlers): Promise<void>
  /** Flushes buffered audio, then releases the microphone. */
  stop(): Promise<void>
  /** Releases the microphone immediately, dropping anything buffered. */
  abort(): void
}

export class RecorderUnavailableError extends Error {}
