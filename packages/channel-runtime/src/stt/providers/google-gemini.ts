import { modelStream } from "../../model-stream"
import { channelServiceBase } from "@opencorvus-ai/channel-config"
import { deadline } from "../../adapters/http"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { SttError, type AudioBuffer, type STTProvider, type STTResult } from "../types"
import { SttTranscriptionError } from "../pipeline"

export class IncompleteTranscriptionError extends Error {
  override readonly name = "IncompleteTranscriptionError"
  constructor() {
    super("Gemini API incomplete transcription")
  }
}

export class GoogleGeminiProvider implements STTProvider {
  readonly name = "google-gemini"
  private apiKey?: string
  private model: string
  private baseURL: string

  constructor(opts: { apiKey?: string; model?: string; baseURL?: string }) {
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

    const base64Data = audio.data.toString("base64")
    const langHint = options?.language ? ` The audio is in ${options.language}.` : ""

    const signal = deadline(30_000, options?.signal)
    const res = await fetch(`${this.baseURL}/models/${this.model}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey ?? "",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                inline_data: {
                  mime_type: audio.mime,
                  data: base64Data,
                },
              },
              {
                text: `Transcribe the audio exactly as spoken. Output ONLY the transcription text, nothing else.${langHint}`,
              },
            ],
          },
        ],
      }),
      signal,
    })

    await SttError.checkResponse(res, this.name, SttTranscriptionError.http)

    let complete = false
    let text = ""
    for await (const chunk of modelStream(res, signal, "Gemini API")) {
      const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined
      if (!candidate && isRecord(chunk.usageMetadata) && !chunk.promptFeedback) continue
      if (!isRecord(candidate)) throw new Error("Gemini API missing candidate")
      if (complete || (candidate.finishReason !== undefined && candidate.finishReason !== "STOP"))
        throw new IncompleteTranscriptionError()
      complete = candidate.finishReason === "STOP"
      if (!candidate.content && candidate.finishReason === "STOP") continue
      if (!isRecord(candidate.content) || !Array.isArray(candidate.content.parts))
        throw new Error("Gemini API invalid parts")
      for (const part of candidate.content.parts) {
        if (!isRecord(part) || typeof part.text !== "string") throw new Error("Gemini API invalid text part")
        if (!part.thought) text += part.text
      }
    }
    if (!complete) throw new IncompleteTranscriptionError()
    if (!text.trim()) throw new Error("Gemini API empty stream")
    return {
      text: text.trim(),
      provider: this.name,
      durationMs: Math.round(performance.now() - start),
    }
  }
}
