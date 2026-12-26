type SttDiagnostic =
  | { provider: "openai-whisper" | "groq" | "deepgram" | "google-gemini"; status: number }
  | { provider: "local-cli"; exitCode: number | null }
  | { provider: "local-cli"; timeoutMs: number }

const diagnostic = Symbol("sttDiagnostic")

// Keep the pipeline's reason and notice authoritative. Only provider-supplied
// numeric metadata can accompany them, never Error.message, cause or stderr.
export class SttError<Code extends string> extends Error {
  override readonly name = "SttError"
  readonly code: Code
  readonly diagnostic?: SttDiagnostic

  constructor(
    error: Error & { reason: Code; [diagnostic]?: SttDiagnostic },
    notice: (code: Code) => string,
  ) {
    super(notice(error.reason))
    this.code = error.reason
    this.diagnostic = error[diagnostic]
  }

  static annotate<T extends Error>(error: T, details: SttDiagnostic) {
    return Object.assign(error, { [diagnostic]: details })
  }

  static async checkResponse(
    response: Response,
    provider: Exclude<SttDiagnostic["provider"], "local-cli">,
    failure: (status: number) => Error,
  ) {
    if (response.ok) return
    await response.body?.cancel().catch(() => {})
    throw SttError.annotate(failure(response.status), { provider, status: response.status })
  }
}

export interface AudioSource {
  mime: string // "audio/ogg", "audio/webm", etc.
  filename?: string
  size?: number
  duration?: number // seconds, filled when platform provides it
  read(maxFileSizeBytes: number, signal?: AbortSignal): Promise<Buffer>
}

export interface AudioBuffer {
  data: Buffer
  mime: string // "audio/ogg", "audio/webm", etc.
  filename?: string
  size: number
  duration?: number // seconds, filled when platform provides it
}

export interface STTResult {
  text: string
  provider: string // "openai-whisper", "groq", etc.
  language?: string
  durationMs: number // transcription latency
}

export interface STTProvider {
  readonly name: string
  isAvailable(): Promise<boolean>
  transcribe(audio: AudioBuffer, options?: { language?: string; prompt?: string; signal?: AbortSignal }): Promise<STTResult>
}

export interface STTConfig {
  provider: string // single speech-to-text provider name
  language?: string // default language hint
  maxFileSizeBytes?: number // default 25MB
}
