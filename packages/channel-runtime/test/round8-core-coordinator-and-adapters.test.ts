import { describe, expect, test } from "bun:test"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import type { ChannelAdapter, IncomingMessage, MessageHandler } from "../src/adapter"
import { DiscordAdapter } from "../src/adapters/discord"
import { MSTeamsActivityAuth } from "../src/adapters/msteams-auth"
import { SlackAdapter } from "../src/adapters/slack"
import { TelegramAdapter } from "../src/adapters/telegram"
import { ChannelRuntime } from "../src/core"
import { SessionCoordinator } from "../src/session-coordinator"
import { GroqProvider } from "../src/stt/providers/groq"
import { OpenAIWhisperProvider } from "../src/stt/providers/openai-whisper"

describe("Round 8 SessionCoordinator reverse-index contract", () => {
  test("re-binding a thread to a new session transfers reverse-index ownership cleanly", () => {
    const coordinator = new SessionCoordinator<{ sessionId: string; owner: string }>()
    const sessionA = { sessionId: "session-a", owner: "first" }
    const sessionB = { sessionId: "session-b", owner: "second" }

    coordinator.bind("slack:C1:T1", sessionA)
    coordinator.bind("slack:C1:T1", sessionB)

    expect(coordinator.get("slack:C1:T1")).toEqual(sessionB)
    expect(coordinator.findSession("session-b")).toEqual(sessionB)
    expect(coordinator.findSessions("session-b")).toEqual([sessionB])
    expect(coordinator.findSession("session-a")).toBeUndefined()
    expect(coordinator.findSessions("session-a")).toEqual([])

    coordinator.release("session-a")
    expect(coordinator.get("slack:C1:T1")).toEqual(sessionB)
    expect(coordinator.findSession("session-b")).toEqual(sessionB)
  })
})

describe("Round 8 ChannelRuntime delivery queue and event-stream lifecycle", () => {
  test("recovers conversation delivery queue after a failing message so subsequent messages complete", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } })
      },
    })
    let emit: MessageHandler | undefined
    const adapter: ChannelAdapter = {
      platform: "slack",
      async start() {},
      async stop() {},
      async sendMessage() { return { receipt: "accepted" } },
      media: { kind: "binary", async send() { return { receipt: "accepted" } } },
      onMessage(handler) {
        emit = handler
      },
    }

    const runtime = new ChannelRuntime({
      directory: process.cwd(),
      baseUrl: server.url.origin,

      sharedMode: false,
    })
    const processed: string[] = []
    ;(runtime as unknown as { handleMessage: (msg: IncomingMessage) => Promise<void> }).handleMessage = async (msg) => {
      if (msg.id === "m1") throw new Error("transient failure on m1")
      processed.push(msg.id ?? msg.text)
    }
    runtime.register(adapter)

    try {
      const receipt = await runtime.start()
      expect(receipt.channels).toEqual(["slack"])

      await expect(
        emit!({
          id: "m1",
          platform: "slack",
          channel: "C1",
          thread: "T1",
          user: "U1",
          text: "first",
        }),
      ).rejects.toThrow("transient failure on m1")

      await expect(
        emit!({
          id: "m2",
          platform: "slack",
          channel: "C1",
          thread: "T1",
          user: "U1",
          text: "second",
        }),
      ).resolves.toBeUndefined()

      expect(processed).toEqual(["m2"])
    } finally {
      await runtime.stop()
      server.stop(true)
    }
  })

  test("stop() aborts active global event stream and reconnect backoff promptly", async () => {
    const runtime = new ChannelRuntime({ directory: process.cwd(), sharedMode: false })
    const internal = runtime as unknown as {
      running: boolean
      client: {
        global: {
          event: (options?: { signal?: AbortSignal }) => Promise<{ stream: AsyncGenerator<unknown> }>
        }
      }
      handleEvent: (event: unknown) => Promise<void>
      subscribeEvents: () => void
    }

    const observedSignals: AbortSignal[] = []
    const handledEvents: unknown[] = []
    let streamReturned = false
    let streamOpen = Promise.withResolvers<void>()

    internal.running = true
    internal.handleEvent = async (event) => {
      handledEvents.push(event)
    }
    internal.client = {
      global: {
        event: async (options?: { signal?: AbortSignal }) => {
          if (options?.signal) observedSignals.push(options.signal)
          const stream = (async function* () {
            try {
              yield { directory: process.cwd(), payload: { type: "server.connected", properties: {} } }
              streamOpen.resolve()
              await new Promise<void>((resolve) => {
                options?.signal?.addEventListener("abort", () => resolve(), { once: true })
              })
            } finally {
              streamReturned = true
            }
          })()
          return { stream }
        },
      },
    }

    internal.subscribeEvents()
    await streamOpen.promise
    await Bun.sleep(10)

    const stopStarted = performance.now()
    await runtime.stop()
    const stopElapsedMs = performance.now() - stopStarted

    expect(observedSignals).toHaveLength(1)
    expect(observedSignals[0]?.aborted).toBe(true)
    expect(streamReturned).toBe(true)
    expect(handledEvents).toEqual([{ type: "server.connected", properties: {} }])
    expect(stopElapsedMs).toBeLessThan(500)
  })
})

describe("Round 8 MSTeamsActivityAuth single-flight and body cleanup", () => {
  test("deduplicates concurrent OpenID metadata and JWKS fetches to one request each", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256")
    const jwk = await exportJWK(publicKey)
    const kid = "teams-key-1"
    const nowSec = Math.floor(Date.now() / 1000)

    const token = await new SignJWT({ serviceUrl: "https://smba.trafficmanager.net/amer/" })
      .setProtectedHeader({ alg: "RS256", kid })
      .setIssuer("https://api.botframework.com")
      .setAudience("app-123")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey)

    let metadataFetches = 0
    let jwksFetches = 0
    const metadataGate = Promise.withResolvers<void>()
    const jwksGate = Promise.withResolvers<void>()

    const auth = new MSTeamsActivityAuth({
      appId: "app-123",
      metadataURL: "https://auth.example/openid",
      now: () => nowSec * 1000,
      fetch: (async (input: string | URL | Request) => {
        const url = String(input)
        if (url === "https://auth.example/openid") {
          metadataFetches += 1
          await metadataGate.promise
          return Response.json({
            issuer: "https://api.botframework.com",
            jwks_uri: "https://auth.example/jwks",
          })
        }
        if (url === "https://auth.example/jwks") {
          jwksFetches += 1
          await jwksGate.promise
          return Response.json({
            keys: [{ ...jwk, kid, endorsements: ["msteams"] }],
          })
        }
        throw new Error(`Unexpected URL: ${url}`)
      }) as typeof fetch,
    })

    const req = () => new Request("https://bot.example/msteams", { headers: { authorization: `Bearer ${token}` } })
    const activity = { channelId: "msteams", serviceUrl: "https://smba.trafficmanager.net/amer/" }

    const pending = Promise.all([
      auth.verify(req(), activity),
      auth.verify(req(), activity),
      auth.verify(req(), activity),
    ])
    metadataGate.resolve()
    jwksGate.resolve()

    expect(await pending).toEqual([true, true, true])
    expect(metadataFetches).toBe(1)
    expect(jwksFetches).toBe(1)
  })

  test("cancels non-OK OpenID metadata error response body cleanly", async () => {
    const { privateKey } = await generateKeyPair("RS256")
    const token = await new SignJWT({ serviceUrl: "https://smba.trafficmanager.net/amer/" })
      .setProtectedHeader({ alg: "RS256", kid: "teams-key-1" })
      .setIssuer("https://api.botframework.com")
      .setAudience("app-123")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey)

    let bodyCancelled = false
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("upstream error"))
      },
      cancel() {
        bodyCancelled = true
      },
    })

    const auth = new MSTeamsActivityAuth({
      appId: "app-123",
      metadataURL: "https://auth.example/openid",
      fetch: (async () => new Response(stream, { status: 503 })) as unknown as typeof fetch,
    })

    const ok = await auth.verify(
      new Request("https://bot.example/msteams", { headers: { authorization: `Bearer ${token}` } }),
      { channelId: "msteams", serviceUrl: "https://smba.trafficmanager.net/amer/" },
    )

    expect(ok).toBe(false)
    expect(bodyCancelled).toBe(true)
  })
})

describe("Round 8 OpenAI-compatible STT providers", () => {
  test("OpenAIWhisperProvider and GroqProvider share transcription flow with distinct provider identity and error prefix", async () => {
    const originalFetch = globalThis.fetch
    try {
      const seenAuth: string[] = []
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string> | undefined
        seenAuth.push(`${String(input)}|${headers?.Authorization ?? ""}`)
        if (String(input).includes("fail-openai")) return new Response("bad gateway", { status: 502 })
        if (String(input).includes("fail-groq")) return new Response("rate limited", { status: 429 })
        return Response.json({ text: "hello world", language: "en" })
      }) as typeof fetch

      const audioData = Buffer.from("ogg-bytes")
      const audio = { data: audioData, mime: "audio/ogg", size: audioData.byteLength, filename: "clip.ogg" }
      const openai = new OpenAIWhisperProvider({
        apiKey: "sk-openai",
        model: "whisper-1",
        baseURL: "https://openai.example/v1",
      })
      const groq = new GroqProvider({
        apiKey: "gsk-groq",
        model: "whisper-large-v3",
        baseURL: "https://groq.example/openai/v1",
      })

      expect(await openai.isAvailable()).toBe(true)
      expect(await groq.isAvailable()).toBe(true)

      const openaiResult = await openai.transcribe(audio, { language: "en" })
      const groqResult = await groq.transcribe(audio, { prompt: "context" })
      expect(openaiResult).toMatchObject({ text: "hello world", provider: "openai-whisper", language: "en" })
      expect(groqResult).toMatchObject({ text: "hello world", provider: "groq", language: "en" })
      expect(seenAuth).toEqual([
        "https://openai.example/v1/audio/transcriptions|Bearer sk-openai",
        "https://groq.example/openai/v1/audio/transcriptions|Bearer gsk-groq",
      ])

      const failingOpenAI = new OpenAIWhisperProvider({
        apiKey: "sk-openai",
        model: "whisper-1",
        baseURL: "https://fail-openai.example/v1",
      })
      const failingGroq = new GroqProvider({
        apiKey: "gsk-groq",
        model: "whisper-large-v3",
        baseURL: "https://fail-groq.example/v1",
      })
      await expect(failingOpenAI.transcribe(audio)).rejects.toMatchObject({
        name: "SttTranscriptionError",
        reason: "provider_failed",
        detail: "Transcription provider returned HTTP 502",
      })
      await expect(failingGroq.transcribe(audio)).rejects.toMatchObject({
        name: "SttTranscriptionError",
        reason: "provider_failed",
        detail: "Transcription provider returned HTTP 429",
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe("Round 8 Adapter listener idempotency, numeric timestamps, and error containment", () => {
  test("TelegramAdapter registers message listeners once across repeated start() calls", async () => {
    const adapter = new TelegramAdapter({ token: "test-token" })
    const handlers = new Map<string, Array<(ctx: unknown) => Promise<void>>>()
    ;(adapter as unknown as { bot: unknown }).bot = {
      botInfo: { id: 99 },
      on(name: string, fn: (ctx: unknown) => Promise<void>) {
        const list = handlers.get(name) ?? []
        list.push(fn)
        handlers.set(name, list)
      },
      async start(opts?: { onStart?: () => void }) {
        opts?.onStart?.()
      },
      isRunning: () => false,
      async stop() {},
    }

    const received: string[] = []
    adapter.onMessage(async (msg) => {
      received.push(msg.text)
    })

    await adapter.start()
    await adapter.start()

    expect(handlers.get("message:text")).toHaveLength(1)
    expect(handlers.get("message:voice")).toHaveLength(1)
    expect(handlers.get("message:audio")).toHaveLength(1)

    for (const fn of handlers.get("message:text") ?? []) {
      await fn({
        from: { id: 42 },
        chat: { id: 100 },
        message: { message_id: 7, text: "once" },
      })
    }
    expect(received).toEqual(["once"])
  })

  test("SlackAdapter registers message handler once across repeated start() calls and compares ts numerically", async () => {
    const adapter = new SlackAdapter({ token: "xoxb-test", appToken: "xapp-test" })
    const messageHandlers: Array<(input: { message: unknown }) => Promise<void>> = []
    const eventRegistrations: string[] = []
    ;(adapter as unknown as { app: unknown }).app = {
      client: {
        auth: {
          test: async () => ({ user_id: "bot-user" }),
        },
      },
      event(name: string) {
        eventRegistrations.push(name)
      },
      message(fn: (input: { message: unknown }) => Promise<void>) {
        messageHandlers.push(fn)
      },
      async start() {},
      async stop() {},
    }

    const received: string[] = []
    adapter.onMessage(async (msg) => {
      received.push(msg.text)
    })

    await adapter.start()
    await adapter.start()

    expect(messageHandlers).toHaveLength(1)
    expect(eventRegistrations).toEqual([])

    const futureTs = `${Math.floor(Date.now() / 1000) + 60}.000100`
    // 9-digit historical timestamp that lexicographically sorts AFTER 10-digit current timestamps
    const historical9DigitTs = "999999999.000100"

    for (const fn of messageHandlers) {
      await fn({ message: { user: "U1", channel: "C1", ts: historical9DigitTs, text: "stale" } })
      await fn({ message: { user: "U1", channel: "C1", ts: futureTs, text: "fresh" } })
    }
    expect(received).toEqual(["fresh"])
  })

  test("DiscordAdapter catches handler errors inside messageCreate listener instead of throwing unhandled rejections", async () => {
    const adapter = new DiscordAdapter({ token: "test-token" })
    const logged: unknown[][] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => {
      logged.push(args)
    }

    try {
      adapter.onMessage(async () => {
        throw new Error("discord handler failure")
      })

      const client = (adapter as unknown as { client: Record<string, unknown> }).client
      const listener =
        typeof client.listeners === "function"
          ? ((client.listeners as (event: string) => Array<(msg: unknown) => Promise<void>>)("messageCreate")[0] ??
            undefined)
          : (client.handlers as Map<string, (msg: unknown) => Promise<void>> | undefined)?.get("messageCreate")

      expect(typeof listener).toBe("function")
      await expect(
        listener!({
          author: { bot: false, id: "user-1" },
          inGuild: () => true,
          channel: { type: 0, id: "ch-1", isThread: () => false },
          type: 0,
          id: "msg-1",
          channelId: "ch-1",
          content: "trigger",
        }),
      ).resolves.toBeUndefined()

      expect(logged).toHaveLength(1)
      expect(String(logged[0]?.[0])).toContain("[Discord] handler error:")
      expect(String(logged[0]?.[1])).toContain("discord handler failure")
    } finally {
      console.error = originalError
      await adapter.stop()
    }
  })
})
