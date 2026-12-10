import { base, isRecord } from "./adapters/http"

export interface VisionAnalysis {
  description: string
  model: string
  tokens: { prompt: number; completion: number }
}

export interface VisionPipelineOptions {
  apiKey: string
  baseURL?: string
  model?: string
}

export class VisionPipeline {
  private apiKey: string
  private baseURL: string
  private model: string

  constructor(opts: VisionPipelineOptions) {
    this.apiKey = opts.apiKey
    this.baseURL = base((opts.baseURL ?? "").trim())
    this.model = (opts.model ?? "").trim()
  }

  async analyze(imageBase64: string, prompt?: string): Promise<VisionAnalysis> {
    if (!this.baseURL) throw new Error("Vision API baseURL is required")
    if (!this.model) throw new Error("Vision model is required")
    // Guard: skip if base64 payload is too large for the vision API
    const base64MB = imageBase64.length / (1024 * 1024)
    if (base64MB > 10) {
      throw new Error(`Vision skipped: base64 payload too large (${base64MB.toFixed(1)}MB)`)
    }

    const userPrompt =
      prompt ?? "Describe what you see on this screen. Focus on the main content, UI state, and any notable elements."

    const body = {
      model: this.model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:image/png;base64,${imageBase64}` },
            },
            {
              type: "text",
              text: userPrompt,
            },
          ],
        },
      ],
      max_tokens: 512,
    }

    try {
      const url = `${this.baseURL}/chat/completions`
      const fetchOpts: RequestInit = {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      }

      const res = await fetch(url, fetchOpts)

      if (!res.ok) {
        const text = await res.text().catch((e: unknown) => {
          console.warn("[vision] failed to read error response body:", e)
          return ""
        })
        throw new Error(`Vision API ${res.status}: ${text.slice(0, 200)}`)
      }

      const parsed: unknown = await res.json()
      if (!isRecord(parsed)) throw new Error("Vision API returned non-object JSON response")
      const choices = Array.isArray(parsed.choices) ? parsed.choices : []
      const firstChoice = isRecord(choices[0]) ? choices[0] : undefined
      const message = isRecord(firstChoice?.message) ? firstChoice.message : undefined
      const usage = isRecord(parsed.usage) ? parsed.usage : undefined

      return {
        description: typeof message?.content === "string" ? message.content : "(no description)",
        model: typeof parsed.model === "string" && parsed.model ? parsed.model : this.model,
        tokens: {
          prompt: typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : 0,
          completion: typeof usage?.completion_tokens === "number" ? usage.completion_tokens : 0,
        },
      }
    } catch (err) {
      // Re-throw with more context for diagnosis
      if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
        throw new Error(`Vision API aborted (timeout or SSL handshake failure). URL: ${this.baseURL}.`)
      }
      throw err
    }
  }
}
