import type { AudioBuffer, AudioSource, STTConfig, STTProvider, STTResult } from "./types"
import { assertSTTAudioSize, DEFAULT_STT_MAX_FILE_SIZE_BYTES } from "./limits"

const notices = {
  provider_unavailable: "Voice transcription is unavailable.",
  provider_failed: "Voice transcription failed. Please try again.",
  invalid_audio: "The voice message could not be read. Please check its format and size.",
  timeout: "Voice transcription timed out. Please try again.",
} as const

export class SttTranscriptionError extends Error {
  override readonly name = "SttTranscriptionError"

  constructor(readonly reason: keyof typeof notices, readonly detail: string) {
    super(detail)
  }

  static from(error: unknown, phase: "read" | "transcribe" | "probe") {
    if (error instanceof SttTranscriptionError) return error
    if (error instanceof Error && error.name === "TimeoutError")
      return new SttTranscriptionError("timeout", `Speech transcription deadline exceeded during ${phase}`)
    if (phase === "read") return new SttTranscriptionError("invalid_audio", "Audio read or size validation failed")
    if (phase === "probe") return new SttTranscriptionError("provider_unavailable", "Provider probe failed")
    return new SttTranscriptionError("provider_failed", "Provider transcription failed")
  }

  static http(status: number) {
    return new SttTranscriptionError(
      status === 408 || status === 504 ? "timeout" : "provider_failed",
      `Transcription provider returned HTTP ${status}`,
    )
  }

  static notice(reason: keyof typeof notices) {
    return notices[reason]
  }
}

export class STTPipeline {
  private config: STTConfig
  private registry = new Map<string, STTProvider>()
  private provider?: STTProvider

  constructor(config: STTConfig) {
    this.config = config
  }

  register(provider: STTProvider): this {
    this.registry.set(provider.name, provider)
    return this
  }

  /** Probe the configured provider and fail if it is unavailable. */
  async init(): Promise<void> {
    this.provider = undefined
    const name = this.config.provider.trim()
    if (!name) {
      throw new SttTranscriptionError("provider_unavailable", "[STT] STT_PROVIDER must name one provider.")
    }
    const provider = this.registry.get(name)
    if (!provider) {
      throw new SttTranscriptionError("provider_unavailable", "[STT] Provider is not registered.")
    }
    try {
      if (!(await provider.isAvailable()))
        throw new SttTranscriptionError("provider_unavailable", "[STT] Provider is not available.")
    } catch (error) {
      throw SttTranscriptionError.from(error, "probe")
    }
    this.provider = provider
  }

  get isAvailable(): boolean {
    return Boolean(this.provider)
  }

  /** Transcribe audio with the configured provider. */
  async transcribe(audio: AudioSource, signal?: AbortSignal): Promise<STTResult> {
    const provider = this.provider
    if (!provider) throw new SttTranscriptionError("provider_unavailable", "[STT] Pipeline is not initialized.")
    const maxSize = this.config.maxFileSizeBytes ?? DEFAULT_STT_MAX_FILE_SIZE_BYTES
    let phase: "read" | "transcribe" = "read"
    try {
      if (audio.size !== undefined) assertSTTAudioSize(audio.size, maxSize)
      signal?.throwIfAborted()
      const data = await audio.read(maxSize, signal)
      assertSTTAudioSize(data.length, maxSize)
      if (!data.length) throw new SttTranscriptionError("invalid_audio", "Empty voice message")
      const audioBuffer: AudioBuffer = {
        data,
        mime: audio.mime,
        filename: audio.filename,
        size: data.length,
        duration: audio.duration,
      }
      signal?.throwIfAborted()
      phase = "transcribe"
      const result = await provider.transcribe(audioBuffer, { language: this.config.language, signal })
      signal?.throwIfAborted()
      const text = result.text.trim()
      if (!text) throw new SttTranscriptionError("provider_failed", "Empty transcription")
      return { ...result, text }
    } catch (error) {
      signal?.throwIfAborted()
      throw SttTranscriptionError.from(error, phase)
    }
  }
}
