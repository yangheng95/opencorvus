import { channelServiceBase } from "@opencorvus-ai/channel-config"
import { deadline } from "../../adapters/http"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { SttError, type AudioBuffer, type STTProvider, type STTResult } from "../types"
import { SttTranscriptionError } from "../pipeline"

export class OpenAICompatibleSTTProvider implements STTProvider {
  readonly name: "openai-whisper" | "groq"
  private readonly errorLabel: string
  private apiKey?: string
  private model: string
  private baseURL: string

  constructor(opts: {
    name: "openai-whisper" | "groq"
    errorLabel: string
    apiKey?: string
    model?: string
    baseURL?: string
  }) {
    this.name = opts.name
    this.errorLabel = opts.errorLabel
    this.apiKey = opts.apiKey
    this.model = opts.model ?? ""
    this.baseURL = channelServiceBase(opts.baseURL?.trim() ?? "") ?? ""
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey && !!this.model && !!this.baseURL
  }

  async transcribe(
    audio: AudioBuffer,
    options?: { language?: string; prompt?: string; signal?: AbortSignal },
  ): Promise<STTResult> {
    const start = performance.now()

    const form = new FormData()
    form.append("file", new Blob([new Uint8Array(audio.data)], { type: audio.mime }), audio.filename ?? "audio.ogg")
    form.append("model", this.model)
    if (options?.language) form.append("language", options.language)
    if (options?.prompt) form.append("prompt", options.prompt)

    const res = await fetch(`${this.baseURL}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: deadline(30_000, options?.signal),
    })

    await SttError.checkResponse(res, this.name, SttTranscriptionError.http)

    const parsed: unknown = await res.json()
    if (!isRecord(parsed) || typeof parsed.text !== "string") {
      throw new SttTranscriptionError("provider_failed", `${this.errorLabel} API returned malformed transcription response`)
    }
    return {
      text: parsed.text,
      provider: this.name,
      language: typeof parsed.language === "string" ? parsed.language : undefined,
      durationMs: Math.round(performance.now() - start),
    }
  }
}

export class OpenAIWhisperProvider extends OpenAICompatibleSTTProvider {
  constructor(opts: { apiKey?: string; model?: string; baseURL?: string }) {
    super({ ...opts, name: "openai-whisper", errorLabel: "OpenAI" })
  }
}
