import { modelStream } from "./model-stream"
import { base, deadline } from "./adapters/http"
import { isRecord } from "@opencorvus-ai/util/is-record"

interface VisionAnalysis {
  description: string
  model: string
  tokens: { prompt: number; completion: number }
}

interface VisionPipelineOptions {
  apiKey: string
  baseURL?: string
  model?: string
}

type VisionDiagnostic =
  | { code: "provider_http"; status: number }
  | { code: "aborted" | "stream_error" | "provider_failure" | "invalid_configuration" | "image_too_large" }
  | { code: "incomplete_analysis"; reason: string }

class VisionError extends Error {
  constructor(
    readonly diagnostic: VisionDiagnostic,
    message = "Vision analysis failed.",
  ) {
    super(message)
  }
}

export function visionDiagnostic(error: unknown): VisionDiagnostic {
  return error instanceof VisionError ? error.diagnostic : { code: "provider_failure" }
}

export class IncompleteVisionAnalysisError extends VisionError {
  override readonly name = "IncompleteVisionAnalysisError"
  readonly code = "incomplete_analysis"
  readonly reason: string

  constructor(value: unknown) {
    const reason =
      value === "length" || value === "content_filter" || value === "error" || value === "missing_finish_reason"
        ? value
        : "invalid_reason"
    super({ code: "incomplete_analysis", reason }, "Vision analysis incomplete.")
    this.reason = reason
  }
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

  async analyze(imageBase64: string, prompt?: string, abort?: AbortSignal): Promise<VisionAnalysis> {
    if (!this.baseURL) throw new VisionError({ code: "invalid_configuration" }, "Vision API baseURL is required")
    if (!this.model) throw new VisionError({ code: "invalid_configuration" }, "Vision model is required")
    // Guard: skip if base64 payload is too large for the vision API
    const base64MB = imageBase64.length / (1024 * 1024)
    if (base64MB > 10) {
      throw new VisionError({ code: "image_too_large" }, "Vision skipped: base64 payload too large")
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
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 512,
    }

    try {
      const url = `${this.baseURL}/chat/completions`
      const signal = deadline(60_000, abort)
      const fetchOpts: RequestInit = {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      }

      const res = await fetch(url, fetchOpts).catch((error: unknown) => {
        if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error
        throw new VisionError({ code: "provider_failure" })
      })

      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new VisionError({ code: "provider_http", status: res.status })
      }

      const result: VisionAnalysis = { description: "", model: this.model, tokens: { prompt: 0, completion: 0 } }
      let complete = false
      for await (const chunk of modelStream(res, signal, "Vision API", true)) {
        if (typeof chunk.model === "string" && chunk.model) result.model = chunk.model
        if (isRecord(chunk.usage)) {
          if (typeof chunk.usage.prompt_tokens === "number") result.tokens.prompt = chunk.usage.prompt_tokens
          if (typeof chunk.usage.completion_tokens === "number")
            result.tokens.completion = chunk.usage.completion_tokens
        }
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
        if (!choice && isRecord(chunk.usage)) continue
        if (!isRecord(choice)) throw new Error("Vision API invalid stream delta")
        if (choice.finish_reason != null) {
          if (choice.finish_reason !== "stop") throw new IncompleteVisionAnalysisError(choice.finish_reason)
          complete = true
        }
        if (!isRecord(choice.delta)) throw new Error("Vision API invalid stream delta")
        if (typeof choice.delta.content === "string") result.description += choice.delta.content
      }
      if (!result.description.trim()) throw new Error("Vision API empty stream")
      if (!complete) throw new IncompleteVisionAnalysisError("missing_finish_reason")
      return result
    } catch (err) {
      if (err instanceof VisionError) throw err
      if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
        throw new VisionError({ code: "aborted" }, "Vision API aborted.")
      }
      if (err instanceof Error && err.message === "Vision API returned non-object JSON response")
        throw new VisionError({ code: "stream_error" }, "Vision API returned non-object JSON response")
      throw new VisionError({ code: "stream_error" }, "Vision API stream error")
    }
  }
}
