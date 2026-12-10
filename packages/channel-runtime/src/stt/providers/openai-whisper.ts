import type { AudioBuffer, STTProvider, STTResult } from "../types"

export class OpenAICompatibleSTTProvider implements STTProvider {
  readonly name: string
  private readonly errorLabel: string
  private apiKey?: string
  private model: string
  private baseURL: string

  constructor(opts: { name: string; errorLabel: string; apiKey?: string; model?: string; baseURL?: string }) {
    this.name = opts.name
    this.errorLabel = opts.errorLabel
    this.apiKey = opts.apiKey
    this.model = opts.model ?? ""
    this.baseURL = opts.baseURL ?? ""
  }

  async isAvailable(): Promise<boolean> {
    return !!this.apiKey && !!this.model && !!this.baseURL
  }

  async transcribe(audio: AudioBuffer, options?: { language?: string; prompt?: string }): Promise<STTResult> {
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
      signal: AbortSignal.timeout(30_000),
    })

    if (!res.ok) {
      const body = await res.text().catch(() => "")
      throw new Error(`${this.errorLabel} API ${res.status}: ${body.slice(0, 200)}`)
    }

    const json = (await res.json()) as { text: string; language?: string }
    return {
      text: json.text,
      provider: this.name,
      language: json.language,
      durationMs: Math.round(performance.now() - start),
    }
  }
}

export class OpenAIWhisperProvider extends OpenAICompatibleSTTProvider {
  constructor(opts: { apiKey?: string; model?: string; baseURL?: string }) {
    super({ ...opts, name: "openai-whisper", errorLabel: "OpenAI" })
  }
}
