import { describe, expect, test } from "bun:test"
import { bootstrapChannelRuntime } from "../src/index"
import { createConfiguredSTT } from "../src/stt/setup"
import { STTPipeline } from "../src/stt/pipeline"
import type { AudioBuffer, AudioSource, STTProvider, STTResult } from "../src/stt/types"

function audio(): AudioSource {
  return {
    mime: "audio/ogg",
    size: 5,
    async read() {
      return Buffer.from("audio")
    },
  }
}

function source(opts?: { size?: number; read?: () => Promise<Buffer> }): AudioSource {
  return {
    mime: "audio/ogg",
    size: opts?.size ?? 5,
    read: opts?.read ?? (async () => Buffer.from("audio")),
  }
}

function provider(
  name: string,
  opts: { available?: boolean; fail?: boolean; calls: { transcribe: number } },
): STTProvider {
  return {
    name,
    async isAvailable() {
      return opts.available ?? true
    },
    async transcribe(_audio: AudioBuffer): Promise<STTResult> {
      opts.calls.transcribe += 1
      if (opts.fail) throw new Error(`${name} failed`)
      return {
        text: `${name} transcript`,
        provider: name,
        durationMs: 1,
      }
    },
  }
}

describe("STT pipeline", () => {
  test("checks the remote server before attaching", async () => {
    for (const url of ["http://127.0.0.1:0", "ftp://example.org", "https://example.org/?q=1"]) {
      await expect(bootstrapChannelRuntime({ env: { OPENCORVUS_CHANNEL_SERVER_URL: url } })).rejects.toThrow(
        "Channel server URL must be a valid HTTP(S) service base",
      )
    }
  })

  test("speech providers validate destinations during initialization", async () => {
    for (const [provider, key] of [
      ["deepgram", "DEEPGRAM"], ["google-gemini", "GOOGLE"], ["openai-whisper", "OPENAI"], ["groq", "GROQ"],
    ] as const) {
      const configure = (baseURL: string) => createConfiguredSTT({
        STT_PROVIDER: provider,
        [key + "_API_KEY"]: "example",
        ["STT_" + key + "_MODEL"]: "example",
        ["STT_" + key + "_BASE_URL"]: baseURL,
      })
      await expect(configure("https://example.org:0/v1")).rejects.toMatchObject({ reason: "provider_unavailable" })
      expect(await configure("https://example.org/proxy/v1/")).toBeInstanceOf(STTPipeline)
    }
  })

  test("sends transcription requests beneath the configured path prefix", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request) {
        return Response.json({ results: { channels: [{ alternatives: [{ transcript: new URL(request.url).pathname }] }] } })
      },
    })
    try {
      const pipeline = await createConfiguredSTT({
        STT_PROVIDER: "deepgram", DEEPGRAM_API_KEY: "example", STT_DEEPGRAM_MODEL: "example",
        STT_DEEPGRAM_BASE_URL: server.url.origin + "/prefix/v1/",
      })
      expect((await pipeline?.transcribe(audio()))?.text).toBe("/prefix/v1/listen")
    } finally {
      await server.stop(true)
    }
  })

  test("rejects retired provider-order env", async () => {
    await expect(createConfiguredSTT({ STT_PROVIDERS: "groq,openai-whisper" })).rejects.toThrow("retired")
  })

  test("is disabled when no single provider is configured", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(new ReadableStream()) })
    const messages: string[] = []
    try {
      const { runtime } = await bootstrapChannelRuntime({
        env: { OPENCORVUS_PROJECT_DIR: process.cwd(), OPENCORVUS_CHANNEL_SERVER_URL: server.url.origin },
        onDiagnostic: message => messages.push(message),
      })
      try {
        expect(messages).toContain("STT disabled (STT_PROVIDER not set)")
        expect(await runtime.start()).toEqual({ channels: [], failedChannels: [] })
      } finally {
        await runtime.stop()
      }
    } finally {
      await server.stop(true)
    }
  })

  test("uses only the configured provider and does not try another provider after failure", async () => {
    const first = { transcribe: 0 }
    const second = { transcribe: 0 }
    const pipeline = new STTPipeline({ provider: "first" })
      .register(provider("first", { fail: true, calls: first }))
      .register(provider("second", { calls: second }))

    await pipeline.init()
    await expect(pipeline.transcribe(audio())).rejects.toMatchObject({
      name: "SttTranscriptionError",
      reason: "provider_failed",
    })

    expect(first.transcribe).toBe(1)
    expect(second.transcribe).toBe(0)
  })

  test("rejects unavailable configured providers instead of selecting another registered provider", async () => {
    const first = { transcribe: 0 }
    const second = { transcribe: 0 }
    const pipeline = new STTPipeline({ provider: "first" })
      .register(provider("first", { available: false, calls: first }))
      .register(provider("second", { calls: second }))

    await expect(pipeline.init()).rejects.toMatchObject({
      name: "SttTranscriptionError",
      reason: "provider_unavailable",
    })

    expect(first.transcribe).toBe(0)
    expect(second.transcribe).toBe(0)
  })

  test("rejects oversized source metadata before opening the source or calling the provider", async () => {
    const calls = { transcribe: 0 }
    const reads = { count: 0 }
    const pipeline = new STTPipeline({ provider: "first", maxFileSizeBytes: 4 }).register(provider("first", { calls }))

    await pipeline.init()
    await expect(
      pipeline.transcribe(
        source({
          size: 5,
          read: async () => {
            reads.count += 1
            return Buffer.from("audio")
          },
        }),
      ),
    ).rejects.toMatchObject({
      name: "SttTranscriptionError",
      reason: "invalid_audio",
    })

    expect(reads.count).toBe(0)
    expect(calls.transcribe).toBe(0)
  })
})
