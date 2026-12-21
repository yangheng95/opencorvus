import { base, deadline } from "../../adapters/http"
import { isRecord } from "@opencorvus-ai/util/is-record"
import type { AudioBuffer, STTProvider, STTResult } from "../types"

export class DeepgramProvider implements STTProvider {
  readonly name = "deepgram"
  private apiKey?: string
  private model: string
  private baseURL: string

  constructor(opts: { apiKey?: string; model?: string; baseURL?: string }) {
    this.apiKey = opts.apiKey
    this.model = opts.model ?? ""
    this.baseURL = base((opts.baseURL ?? "").trim())
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey && !!this.model && !!this.baseURL
  }

  async transcribe(
    audio: AudioBuffer,
    options?: { language?: string; prompt?: string; signal?: AbortSignal },
  ): Promise<STTResult> {
    const start = performance.now()

    const params = new URLSearchParams({ model: this.model })
    if (options?.language) params.set("language", options.language)

    const res = await fetch(`${this.baseURL}/listen?${params}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${this.apiKey}`,
        "Content-Type": audio.mime,
      },
      body: new Uint8Array(audio.data),
      signal: deadline(30_000, options?.signal),
    })

    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new Error(`Deepgram API ${res.status}: ${body.slice(0, 200)}`)
    }

    const parsed: unknown = await res.json()
    const results = isRecord(parsed) && isRecord(parsed.results) ? parsed.results : undefined
    const channels = Array.isArray(results?.channels) ? results.channels : []
    const channel = isRecord(channels[0]) ? channels[0] : undefined
    const alternatives = Array.isArray(channel?.alternatives) ? channel.alternatives : []
    const firstAlt = isRecord(alternatives[0]) ? alternatives[0] : undefined
    const transcript = typeof firstAlt?.transcript === "string" ? firstAlt.transcript : ""
    return {
      text: transcript,
      provider: this.name,
      language: typeof channel?.detected_language === "string" ? channel.detected_language : undefined,
      durationMs: Math.round(performance.now() - start),
    }
  }
}
