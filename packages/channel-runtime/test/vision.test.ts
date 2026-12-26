import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { VisionPipeline } from "../src/vision"

let oldFetch: typeof globalThis.fetch
let oldSslCertFile: string | undefined

beforeEach(() => {
  oldFetch = globalThis.fetch
  oldSslCertFile = process.env.SSL_CERT_FILE
})

afterEach(() => {
  globalThis.fetch = oldFetch
  if (oldSslCertFile === undefined) {
    delete process.env.SSL_CERT_FILE
  } else {
    process.env.SSL_CERT_FILE = oldSslCertFile
  }
})

describe("vision pipeline", () => {
  test("streams a vision request using the Windows default trust settings", async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    })
    delete process.env.SSL_CERT_FILE
    const calls: Array<RequestInit | undefined> = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init)
      return new Response(
        "data: " +
          JSON.stringify({
            model: "vision-model",
            choices: [{ delta: { content: "screen" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 3, completion_tokens: 4 },
          }) +
          "\n\ndata: [DONE]\n\n",
      )
    }) as typeof globalThis.fetch

    const pipeline = new VisionPipeline({
      apiKey: "vision-key",
      baseURL: "https://vision.example.test",
      model: "vision-model",
    })

    try {
      expect(await pipeline.analyze("aW1hZ2U=")).toEqual({
        description: "screen",
        model: "vision-model",
        tokens: { prompt: 3, completion: 4 },
      })
    } finally {
      if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor)
    }

    expect(calls).toMatchObject([{ method: "POST", headers: { "Content-Type": "application/json" } }])
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({ stream: true, model: "vision-model" })
    expect(Object.keys(calls[0] ?? {}).sort()).toEqual(["body", "headers", "method", "signal"])
  })

  for (const reason of ["length", "content_filter", "error", "missing_finish_reason"]) {
    test("reports incomplete vision output for " + reason, async () => {
      const choice = {
        delta: { content: "partial" },
        finish_reason: reason === "missing_finish_reason" ? null : reason,
      }
      globalThis.fetch = Object.assign(
        async () => new Response("data: " + JSON.stringify({ choices: [choice] }) + "\n\ndata: [DONE]\n\n"),
        { preconnect: oldFetch.preconnect },
      )
      const pipeline = new VisionPipeline({ apiKey: "fixture", baseURL: "https://vision.example.test", model: "model" })
      await expect(pipeline.analyze("aW1hZ2U=")).rejects.toMatchObject({ code: "incomplete_analysis", reason })
    })
  }
})
