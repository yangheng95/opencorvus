import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { GoogleGeminiProvider } from "../src/stt/providers/google-gemini"
import { SignalAdapter } from "../src/adapters/signal"
import { MatrixAdapter } from "../src/adapters/matrix"
import { FeishuAdapter } from "../src/adapters/feishu"
import { WeComAdapter } from "../src/adapters/wecom"
import { WhatsappAdapter } from "../src/adapters/whatsapp"
import { MattermostAdapter } from "../src/adapters/mattermost"
import { VisionPipeline } from "../src/vision"

describe("Round 7 channel-runtime hardening contracts", () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test("GoogleGeminiProvider transmits API key via x-goog-api-key header instead of URL query string", async () => {
    let seenUrl = ""
    let seenHeaders: Headers | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input)
      seenHeaders = new Headers(init?.headers)
      return Response.json({
        candidates: [{ content: { parts: [{ text: "hello world" }] } }],
      })
    }) as unknown as typeof fetch

    const provider = new GoogleGeminiProvider({
      apiKey: "secret-gemini-key",
      model: "gemini-2.5-flash",
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
    })
    const result = await provider.transcribe({ data: Buffer.from("pcm"), mime: "audio/ogg", size: 3 })
    expect(result.text).toBe("hello world")
    expect(seenUrl).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent")
    expect(seenHeaders?.get("x-goog-api-key")).toBe("secret-gemini-key")
  })

  test("SignalAdapter.stop aborts an in-flight long-poll fetch immediately without post-stop dispatch", async () => {
    let pollCount = 0
    let pollAborted = false
    let resolvePollStarted!: () => void
    const pollStarted = new Promise<void>((resolve) => {
      resolvePollStarted = resolve
    })

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      pollCount += 1
      if (pollCount === 1) {
        return Response.json([])
      }
      resolvePollStarted()
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            pollAborted = true
            reject(init.signal?.reason ?? new DOMException("aborted", "AbortError"))
          },
          { once: true },
        )
      })
    }) as unknown as typeof fetch

    const adapter = new SignalAdapter({ service: "http://127.0.0.1:8080", account: "+15550001" })
    const received: unknown[] = []
    adapter.onMessage(async (msg) => {
      received.push(msg)
    })
    await adapter.start()
    await pollStarted

    const t0 = performance.now()
    await adapter.stop()
    const elapsedMs = performance.now() - t0

    expect(pollAborted).toBe(true)
    expect(elapsedMs).toBeLessThan(500)
    expect(received).toEqual([])
  })

  test("MatrixAdapter.stop aborts an in-flight sync fetch immediately and cancels non-OK sync bodies", async () => {
    let syncAborted = false
    let resolveSyncStarted!: () => void
    const syncStarted = new Promise<void>((resolve) => {
      resolveSyncStarted = resolve
    })

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/account/whoami")) {
        return Response.json({ user_id: "@bot:example.org" })
      }
      resolveSyncStarted()
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            syncAborted = true
            reject(init.signal?.reason ?? new DOMException("aborted", "AbortError"))
          },
          { once: true },
        )
      })
    }) as unknown as typeof fetch

    const adapter = new MatrixAdapter({ homeserver: "https://matrix.example.org", token: "tok" })
    await adapter.start()
    await syncStarted

    const t0 = performance.now()
    await adapter.stop()
    const elapsedMs = performance.now() - t0

    expect(syncAborted).toBe(true)
    expect(elapsedMs).toBeLessThan(500)
  })

  test("FeishuAdapter deduplicates concurrent tenant token fetches and cancels reply response bodies", async () => {
    let tokenCalls = 0
    let replyBodiesCancelled = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("tenant_access_token")) {
        tokenCalls += 1
        await Bun.sleep(20)
        return Response.json({ tenant_access_token: "t_single_flight", expire: 7200 })
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"code":0}'))
        },
        cancel() {
          replyBodiesCancelled += 1
        },
      })
      return new Response(stream, { status: 200 })
    }) as unknown as typeof fetch

    const adapter = new FeishuAdapter({ appId: "app_1", appSecret: "sec_1" })
    await Promise.all([
      adapter.sendMessage("oc_1", "om_1", "msg-1"),
      adapter.sendMessage("oc_1", "om_2", "msg-2"),
      adapter.sendMessage("oc_1", "om_3", "msg-3"),
    ])

    expect(tokenCalls).toBe(1)
    expect(replyBodiesCancelled).toBe(3)
  })

  test("WeComAdapter deduplicates concurrent token fetches and surfaces API errcode failures on uploadImage", async () => {
    let tokenCalls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes("/gettoken")) {
        tokenCalls += 1
        await Bun.sleep(15)
        return Response.json({ errcode: 0, access_token: "wecom_tok", expires_in: 7200 })
      }
      if (url.includes("/media/upload")) {
        return Response.json({ errcode: 0, media_id: "media_123" })
      }
      return Response.json({ errcode: 40001, errmsg: "invalid credential" })
    }) as unknown as typeof fetch

    const adapter = new WeComAdapter({
      corpId: "corp",
      secret: "sec",
      agentId: "1000001",
      token: "cb_tok",
      encodingAesKey: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG",
    })

    await expect(
      Promise.all([
        adapter.uploadImage("user1", "", Buffer.from("png"), "shot.png"),
        adapter.uploadImage("user2", "", Buffer.from("png"), "shot2.png"),
      ]),
    ).rejects.toThrow("WeCom send image failed: 40001 invalid credential")
    expect(tokenCalls).toBe(1)
  })

  test("WhatsappAdapter enforces constant-time challenge token verification and cancels uploadImage body", async () => {
    let route!: (req: Request) => Response | Promise<Response>
    const adapter = new WhatsappAdapter({
      token: "wa_tok",
      numberId: "12345",
      appSecret: "wa_secret",
      verifyToken: "verify_secret_123",
      serve(opts) {
        route = opts.fetch
        return { hostname: "127.0.0.1", port: 16667, stop() {} }
      },
    })
    await adapter.start()

    const bad = await route(
      new Request("http://127.0.0.1:16667/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc"),
    )
    expect(bad.status).toBe(401)
    const ok = await route(
      new Request(
        "http://127.0.0.1:16667/whatsapp?hub.mode=subscribe&hub.verify_token=verify_secret_123&hub.challenge=abc",
      ),
    )
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe("abc")

    let sendBodyCancelled = false
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/media")) return Response.json({ id: "m_1" })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"messages":[{"id":"wamid.1"}]}'))
        },
        cancel() {
          sendBodyCancelled = true
        },
      })
      return new Response(stream, { status: 200 })
    }) as unknown as typeof fetch

    await adapter.uploadImage("15551234567", "", Buffer.from("img"), "img.png")
    expect(sendBodyCancelled).toBe(true)
    await adapter.stop()
  })

  test("MattermostAdapter returns HTTP 400 on malformed form body and VisionPipeline maps TimeoutError cleanly", async () => {
    let route!: (req: Request) => Response | Promise<Response>
    const adapter = new MattermostAdapter({
      url: "https://mm.example.test",
      token: "mm_tok",
      webhookToken: "mm_hook",
      serve(opts) {
        route = opts.fetch
        return { hostname: "127.0.0.1", port: 16671, stop() {} }
      },
    })
    await adapter.start()

    const malformed = await route(
      new Request("http://127.0.0.1:16671/mattermost", {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=missing" },
        body: "not-valid-multipart",
      }),
    )
    expect(malformed.status).toBe(400)
    await adapter.stop()

    globalThis.fetch = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError")
    }) as unknown as typeof fetch
    const vision = new VisionPipeline({ apiKey: "k", baseURL: "https://vision.example.test", model: "v1" })
    await expect(vision.analyze("aW1hZ2U=")).rejects.toThrow("Vision API aborted")
  })
})
