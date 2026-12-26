import { STTPipeline } from "../src/stt/pipeline"
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ChannelRuntime } from "../src/core"
import type { ChannelAdapter, MessageHandler } from "../src/adapter"
import type { AudioSource } from "../src/stt/types"
import { OpenAIWhisperProvider } from "../src/stt/providers/openai-whisper"
import { DeepgramProvider } from "../src/stt/providers/deepgram"
import { GoogleGeminiProvider } from "../src/stt/providers/google-gemini"
import { LocalCLIProvider } from "../src/stt/providers/local-cli"
import { VisionPipeline } from "../src/vision"

class FakeAdapter implements ChannelAdapter {
  readonly media = { kind: "binary", send: this.uploadImage.bind(this) } as const
  readonly platform = "slack"
  sent: Array<{ channel: string; thread: string; text: string }> = []
  handler?: MessageHandler

  async start() {}

  async stop() {}

  async sendMessage(channel: string, thread: string, text: string) {
    this.sent.push({ channel, thread, text })
    return { receipt: "accepted" }
  }

  async uploadImage() {
    return { receipt: "accepted" }
  }

  onMessage(handler: MessageHandler): void {
    this.handler = handler
  }
}

function audio(): AudioSource {
  return {
    mime: "audio/ogg",
    size: 12,
    async read() {
      return Buffer.alloc(12)
    },
  }
}

async function startedRuntime(adapter: FakeAdapter, onDiagnostic?: (message: string) => void) {
  const directory = await mkdtemp(join(tmpdir(), "opencorvus-channel-stt-"))
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/global/event")
        return new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } })
      return Response.json({ status: "page", parts: [] })
    },
  })
  const runtime = new ChannelRuntime({ baseUrl: server.url.origin, directory, onDiagnostic })
  runtime.register(adapter)
  await runtime.start()
  return {
    runtime,
    directory,
    async [Symbol.asyncDispose]() {
      await runtime.stop()
      server.stop(true)
      await rm(directory, { recursive: true, force: true })
    },
  }
}

describe("channel runtime STT handling", () => {
  test("returns the configured-provider notice for an unsupported voice message", async () => {
    const adapter = new FakeAdapter()
    await using context = await startedRuntime(adapter)
    await context.runtime.handleMessage({
      id: "fake-voice-event-1",
      platform: adapter.platform,
      channel: "C1",
      thread: "T1",
      user: "U1",
      text: "",
      audio: audio(),
    })

    expect(adapter.sent).toEqual([
      {
        channel: "C1",
        thread: "T1",
        text: "Voice transcription is unavailable.",
      },
    ])
  })

  test("reports the public provider notice and a separate bounded diagnostic for each HTTP failure", async () => {
    const adapter = new FakeAdapter()
    const diagnostics: string[] = []
    await using context = await startedRuntime(adapter, (message) => diagnostics.push(message))
    using upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("private upstream details".repeat(500), { status: 429 }),
    })
    const opts = { apiKey: "fixture", model: "test", baseURL: upstream.url.origin }
    for (const provider of [
      new OpenAIWhisperProvider(opts),
      new DeepgramProvider(opts),
      new GoogleGeminiProvider(opts),
    ]) {
      const pipeline = new STTPipeline({ provider: provider.name }).register(provider)
      await pipeline.init()
      context.runtime.setSTT(pipeline)
      await adapter.handler!({
        id: "voice-" + provider.name,
        platform: adapter.platform,
        channel: "C1",
        thread: "T1",
        user: "U1",
        text: "typed fallback",
        audio: audio(),
      })
      expect(adapter.sent.shift()).toEqual({
        channel: "C1",
        thread: "T1",
        text: "Voice transcription failed. Please try again.",
      })
      expect(JSON.parse(diagnostics.shift()!)).toEqual({
        source: "stt",
        code: "provider_failed",
        provider: provider.name,
        status: 429,
      })
    }
    await expect(new VisionPipeline(opts).analyze("aW1hZ2U=")).rejects.toMatchObject({
      message: "Vision analysis failed.",
      diagnostic: { code: "provider_http", status: 429 },
    })
  })

  test("reports only the process exit code when a local transcriber writes private stderr", async () => {
    const adapter = new FakeAdapter()
    const diagnostics: string[] = []
    await using context = await startedRuntime(adapter, (message) => diagnostics.push(message))
    const provider = new LocalCLIProvider({
      temporary: context.directory,
      command: `"${process.execPath}" -e "console.error('private transcription details');process.exit(7)"`,
    })
    const pipeline = new STTPipeline({ provider: provider.name }).register(provider)
    await pipeline.init()
    context.runtime.setSTT(pipeline)
    await adapter.handler!({
      id: "local-voice",
      platform: adapter.platform,
      channel: "C1",
      thread: "T1",
      user: "U1",
      text: "",
      audio: audio(),
    })
    expect(adapter.sent).toEqual([
      { channel: "C1", thread: "T1", text: "Voice transcription failed. Please try again." },
    ])
    expect(diagnostics.map((line) => JSON.parse(line))).toEqual([
      { source: "stt", code: "provider_failed", provider: "local-cli", exitCode: 7 },
    ])
  }, 15_000)
})
