import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { DiscordAdapter } from "../src/adapters/discord"
import { SlackAdapter } from "../src/adapters/slack"
import { TelegramAdapter } from "../src/adapters/telegram"
import { applyDashscopeRuntime } from "../src/dashscope"
import { DeepgramProvider } from "../src/stt/providers/deepgram"
import { GoogleGeminiProvider } from "../src/stt/providers/google-gemini"
import { LocalCLIProvider } from "../src/stt/providers/local-cli"
import { OpenAIWhisperProvider } from "../src/stt/providers/openai-whisper"
import { VisionPipeline } from "../src/vision"

describe("round 25 STT, Vision, DashScope, and adapter hardening", () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe("LocalCLIProvider hardening", () => {
    test("probes path-qualified executables directly and handles whitespace-only commands cleanly", async () => {
      const present = new LocalCLIProvider({ command: `"${process.execPath}" --version` })
      expect(await present.isAvailable()).toBe(true)

      const missing = new LocalCLIProvider({
        command: path.join(os.tmpdir(), "nonexistent-opencorvus-stt-binary-xyz.exe"),
      })
      expect(await missing.isAvailable()).toBe(false)

      const blank = new LocalCLIProvider({ command: "   " })
      expect(await blank.isAvailable()).toBe(false)
      await expect(blank.transcribe({ data: Buffer.from("abc"), mime: "audio/ogg", size: 3 })).rejects.toThrow(
        "local CLI command is empty",
      )
    })

    test("sanitizes MIME parameters/traversal and drops --language={{Language}} without deleting preceding flags", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round25-cli-"))
      try {
        const script = path.join(root, "capture-args.cjs")
        const recordFile = path.join(root, "captured.json")
        await writeFile(
          script,
          [
            "const fs = require('node:fs')",
            "const path = require('node:path')",
            "const args = process.argv.slice(2)",
            "const outputDir = args[args.length - 1]",
            "const mediaPath = args[args.length - 2]",
            `fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({ args, mediaBase: path.basename(mediaPath), mediaExists: fs.existsSync(mediaPath) }))`,
            "fs.writeFileSync(path.join(outputDir, 'input.txt'), 'ok transcript')",
          ].join("\n"),
          "utf8",
        )

        const provider = new LocalCLIProvider({
          command: `"${process.execPath}" "${script}" --model base --language={{Language}} {{MediaPath}} {{OutputDir}}`,
          timeoutMs: 5_000,
        })

        const res1 = await provider.transcribe({
          data: Buffer.from("audio-bytes"),
          mime: "audio/ogg; codecs=opus",
          size: 11,
        })
        expect(res1.text).toBe("ok transcript")
        const captured1 = JSON.parse(await readFile(recordFile, "utf8")) as {
          args: string[]
          mediaBase: string
          mediaExists: boolean
        }
        expect(captured1.args.slice(0, 2)).toEqual(["--model", "base"])
        expect(captured1.mediaBase).toBe("input.ogg")
        expect(captured1.mediaExists).toBe(true)

        const res2 = await provider.transcribe({
          data: Buffer.from("audio-bytes"),
          mime: "audio/../../escape",
          size: 11,
        })
        expect(res2.text).toBe("ok transcript")
        const captured2 = JSON.parse(await readFile(recordFile, "utf8")) as {
          mediaBase: string
          mediaExists: boolean
        }
        expect(captured2.mediaBase).toBe("input.ogg")
        expect(captured2.mediaExists).toBe(true)
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })
  })

  describe("TelegramAdapter hardening", () => {
    test("isolates handler errors, validates chat/reply IDs, and rejects unsafe Telegram file_path values", async () => {
      const adapter = new TelegramAdapter({ token: "tg-secret-token" })
      const handlers = new Map<string, (ctx: unknown) => Promise<void>>()
      const sendCalls: Array<{ chatId: number; text: string; options?: unknown }> = []
      const photoCalls: Array<{ chatId: number; options?: unknown }> = []
      let returnedFilePath = "../escape.ogg"
      let botErrorHandlerRegistered = false

      ;(adapter as unknown as { bot: unknown }).bot = {
        botInfo: { id: 99 },
        catch() {
          botErrorHandlerRegistered = true
        },
        on(name: string, fn: (ctx: unknown) => Promise<void>) {
          handlers.set(name, fn)
        },
        async start(opts?: { onStart?: () => void }) {
          opts?.onStart?.()
        },
        isRunning: () => false,
        async stop() {},
        api: {
          getFile: async () => ({ file_path: returnedFilePath }),
          sendMessage: async (chatId: number, text: string, options?: unknown) => {
            sendCalls.push({ chatId, text, options })
            return { message_id: 12 }
          },
          sendPhoto: async (chatId: number, _file: unknown, options?: unknown) => {
            photoCalls.push({ chatId, options })
            return { message_id: 13 }
          },
        },
      }

      const delivered: string[] = []
      let capturedVoiceRead: ((limit: number) => Promise<Buffer>) | undefined
      adapter.onMessage(async (msg) => {
        if (msg.text === "boom") throw new Error("transient tg failure")
        delivered.push(msg.text)
        if (msg.audio) capturedVoiceRead = msg.audio.read
      })

      await adapter.start()
      expect(botErrorHandlerRegistered).toBe(true)

      const onText = handlers.get("message:text")!
      await onText({ from: { id: 1 }, chat: { id: 100 }, message: { message_id: 1, text: "boom" } })
      await onText({ from: { id: 1 }, chat: { id: 100 }, message: { message_id: 2, text: "recovered" } })
      expect(delivered).toEqual(["recovered"])

      await adapter.sendMessage("100", "", "top-level")
      await adapter.sendMessage("100", "42", "threaded")
      await adapter.uploadImage("100", "", Buffer.from("png"), "shot.png", "Shot")
      expect(sendCalls).toEqual([
        { chatId: 100, text: "top-level", options: undefined },
        { chatId: 100, text: "threaded", options: { reply_parameters: { message_id: 42 } } },
      ])
      expect(photoCalls).toEqual([{ chatId: 100, options: { caption: "Shot" } }])

      await expect(adapter.sendMessage("not-numeric", "", "fail")).rejects.toThrow(
        "Invalid Telegram chat id: not-numeric",
      )

      const onVoice = handlers.get("message:voice")!
      await onVoice({
        from: { id: 1 },
        chat: { id: 100 },
        message: { message_id: 3, caption: "voice", voice: { file_id: "f1", duration: 2, file_size: 10 } },
      })
      await expect(capturedVoiceRead!(1024)).rejects.toThrow("[Telegram] getFile returned an unsafe file_path")

      returnedFilePath = "/absolute.ogg"
      await expect(capturedVoiceRead!(1024)).rejects.toThrow("[Telegram] getFile returned an unsafe file_path")
    })
  })

  describe("DiscordAdapter and SlackAdapter hardening", () => {
    test("DiscordAdapter omits reply reference when thread is empty and includes it when set", async () => {
      const adapter = new DiscordAdapter({ token: "dc-tok" })
      const payloads: Array<Record<string, unknown>> = []
      ;(adapter as unknown as { client: unknown }).client = {
        channels: {
          fetch: async () => ({
            isTextBased: () => true,
            send: async (payload: Record<string, unknown>) => {
              payloads.push(payload)
              return { id: "reply-id" }
            },
          }),
        },
        destroy: async () => {},
      }

      await adapter.sendMessage("ch-1", "", "plain text")
      await adapter.sendMessage("ch-1", "900000000000000009", "reply text")
      await adapter.uploadImage("ch-1", "", Buffer.from("png"), "a.png", "title")

      expect(payloads[0]).toEqual({ content: "plain text", allowedMentions: { parse: [] } })
      expect(payloads[1]).toEqual({
        content: "reply text",
        allowedMentions: { parse: [] },
        reply: { messageReference: "900000000000000009", failIfNotExists: true },
      })
      expect("reply" in payloads[2]!).toBe(false)
      expect(payloads[2]?.content).toBe("title")
    })

    test("SlackAdapter deduplicates concurrent start() calls and rejects missing postMessage ts", async () => {
      const adapter = new SlackAdapter({ token: "xoxb-1", appToken: "xapp-1" })
      let authCalls = 0
      let appStartCalls = 0
      ;(adapter as unknown as { app: unknown }).app = {
        client: {
          auth: {
            test: async () => {
              authCalls += 1
              await new Promise((resolve) => setTimeout(resolve, 20))
              return { user_id: "U_BOT" }
            },
          },
          chat: {
            postMessage: async () => ({ ok: true }),
          },
        },
        message() {},
        start: async () => {
          appStartCalls += 1
        },
        stop: async () => {},
      }

      await Promise.all([adapter.start(), adapter.start()])
      expect(authCalls).toBe(1)
      expect(appStartCalls).toBe(1)
      await expect(adapter.startThread("C1", "hello")).rejects.toThrow("Slack postMessage failed: missing message ts")
    })
  })

  describe("VisionPipeline, DashScope, and cloud STT URL/JSON guards", () => {
    test("VisionPipeline strips trailing slashes, validates config, and rejects non-object JSON", async () => {
      const missingUrl = new VisionPipeline({ apiKey: "k", baseURL: "", model: "m" })
      await expect(missingUrl.analyze("aW1hZ2U=")).rejects.toThrow("Vision API baseURL is required")

      const missingModel = new VisionPipeline({ apiKey: "k", baseURL: "https://v.test", model: "" })
      await expect(missingModel.analyze("aW1hZ2U=")).rejects.toThrow("Vision model is required")

      const seenUrls: string[] = []
      let replyBody: unknown = {
        model: "vision-1",
        choices: [{ delta: { content: "desktop ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        seenUrls.push(String(input))
        return new Response("data: " + JSON.stringify(replyBody) + "\n\ndata: [DONE]\n\n")
      }) as unknown as typeof fetch

      const pipeline = new VisionPipeline({ apiKey: "k", baseURL: "https://vision.example.test///", model: "vision-1" })
      const ok = await pipeline.analyze("aW1hZ2U=")
      expect(seenUrls[0]).toBe("https://vision.example.test/chat/completions")
      expect(ok).toEqual({ description: "desktop ok", model: "vision-1", tokens: { prompt: 10, completion: 5 } })

      replyBody = null
      await expect(pipeline.analyze("aW1hZ2U=")).rejects.toThrow("Vision API returned non-object JSON response")
    })

    test("applyDashscopeRuntime handles non-object auth.json without crashing", async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-round25-dashscope-"))
      const prevData = process.env.XDG_DATA_HOME
      const prevRuntimeRoot = process.env.OPENCORVUS_RUNTIME_ROOT
      try {
        delete process.env.OPENCORVUS_RUNTIME_ROOT
        process.env.XDG_DATA_HOME = root
        const dataDir = path.join(root, "opencorvus")
        await mkdir(dataDir, { recursive: true })
        await writeFile(path.join(dataDir, "auth.json"), "null", "utf8")

        const runtime = await applyDashscopeRuntime(dataDir)
        expect(runtime.key).toBeUndefined()
        expect(runtime.authProvider).toBe("alibaba-cn")
      } finally {
        if (prevData === undefined) delete process.env.XDG_DATA_HOME
        else process.env.XDG_DATA_HOME = prevData
        if (prevRuntimeRoot === undefined) delete process.env.OPENCORVUS_RUNTIME_ROOT
        else process.env.OPENCORVUS_RUNTIME_ROOT = prevRuntimeRoot
        await rm(root, { recursive: true, force: true })
      }
    })

    test("cloud STT providers strip trailing baseURL slashes and guard malformed JSON responses", async () => {
      const seenUrls: string[] = []
      let payload: unknown = {}
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        seenUrls.push(String(input))
        return String(input).includes(":streamGenerateContent")
          ? new Response("data: " + JSON.stringify(payload) + "\n\ndata: [DONE]\n\n")
          : Response.json(payload)
      }) as unknown as typeof fetch

      const sample = { data: Buffer.from("pcm"), mime: "audio/ogg", size: 3 }

      const dg = new DeepgramProvider({ apiKey: "dg_k", model: "nova-2", baseURL: "https://api.deepgram.com/v1///" })
      payload = {}
      const dgResult = await dg.transcribe(sample)
      expect(seenUrls[0]).toBe("https://api.deepgram.com/v1/listen?model=nova-2")
      expect(dgResult.text).toBe("")

      const gemini = new GoogleGeminiProvider({
        apiKey: "gm_k",
        model: "gemini-2.5-flash",
        baseURL: "https://generativelanguage.googleapis.com/v1beta//",
      })
      payload = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "  spoken text  " }] } }] }
      const gmResult = await gemini.transcribe(sample)
      expect(seenUrls[1]).toBe(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
      )
      expect(gmResult.text).toBe("spoken text")

      const whisper = new OpenAIWhisperProvider({
        apiKey: "oa_k",
        model: "whisper-1",
        baseURL: "https://api.openai.com/v1/",
      })
      payload = { unexpected: true }
      await expect(whisper.transcribe(sample)).rejects.toThrow("OpenAI API returned malformed transcription response")
      expect(seenUrls[2]).toBe("https://api.openai.com/v1/audio/transcriptions")
    })
  })
})
