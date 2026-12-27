import type { IncomingMessage } from "../src/adapter"
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { DEFAULT_STT_MAX_FILE_SIZE_BYTES } from "../src/stt/limits"

type VoiceCtx = {
  from: { id: number }
  chat: { id: number }
  message: {
    message_id: number
    caption: string
    voice: { file_id: string; duration: number; file_size: number }
  }
}

let lastBot: FakeTelegramBot | undefined
let startFailure: Error | undefined

class FakeTelegramBot {
  handlers = new Map<string, (ctx: VoiceCtx) => Promise<void> | void>()
  botInfo = { id: 99 }
  running = false
  polling = Promise.withResolvers<void>()
  getFileCalls = 0
  api = {
    getFile: async (_fileId: string) => {
      this.getFileCalls += 1
      return { file_path: "voice.ogg" }
    },
    sendMessage: async () => undefined,
    sendPhoto: async () => undefined,
  }

  constructor() {
    lastBot = this
  }

  on(name: string, handler: (ctx: VoiceCtx) => Promise<void> | void) {
    this.handlers.set(name, handler)
  }

  async start(options?: { onStart?: (botInfo: { id: number }) => void | Promise<void> }) {
    if (startFailure) throw startFailure
    this.running = true
    await options?.onStart?.(this.botInfo)
    return this.polling.promise
  }

  isRunning() {
    return this.running
  }

  async stop() {
    this.running = false
    this.polling.resolve()
  }

  async emit(name: string, ctx: VoiceCtx) {
    await this.handlers.get(name)?.(ctx)
  }
}

class FakeInputFile {
  constructor(
    public buffer: Buffer,
    public filename: string,
  ) {}
}

mock.module("grammy", () => ({
  Bot: FakeTelegramBot,
  InputFile: FakeInputFile,
  GrammyError: class GrammyError extends Error {
    error_code = 0
    description = ""
  },
}))

const { TelegramAdapter } = await import("../src/adapters/telegram")

const originalFetch = globalThis.fetch

beforeEach(() => {
  lastBot = undefined
  startFailure = undefined
  globalThis.fetch = originalFetch
})

describe("telegram adapter audio source", () => {
  test("settles authentication failure through the start receipt", async () => {
    startFailure = new Error("telegram authentication failed")
    const adapter = new TelegramAdapter({ token: "invalid-token" })

    await expect(adapter.start()).rejects.toThrow("telegram authentication failed")
    expect(lastBot?.running).toBe(false)
  })

  test("emits voice metadata without getFile or file download before STT reads", async () => {
    const fetchCalls = { count: 0 }
    globalThis.fetch = mock(async () => {
      fetchCalls.count += 1
      return new Response("audio")
    }) as unknown as typeof fetch

    const adapter = new TelegramAdapter({ token: "telegram-token" })
    const seen: IncomingMessage[] = []
    adapter.onMessage(async (msg) => {
      seen.push(msg)
    })

    await adapter.start()
    await lastBot?.emit("message:voice", {
      from: { id: 1 },
      chat: { id: 2 },
      message: {
        message_id: 3,
        caption: "",
        voice: {
          file_id: "voice-file",
          duration: 4,
          file_size: DEFAULT_STT_MAX_FILE_SIZE_BYTES + 1,
        },
      },
    })

    expect(seen).toHaveLength(1)
    const audio = seen[0]?.audio
    if (!audio) throw new Error("expected audio")
    expect(audio).toMatchObject({
      mime: "audio/ogg",
      size: DEFAULT_STT_MAX_FILE_SIZE_BYTES + 1,
      duration: 4,
    })
    expect(lastBot?.getFileCalls).toBe(0)
    expect(fetchCalls.count).toBe(0)
    await expect(audio.read(DEFAULT_STT_MAX_FILE_SIZE_BYTES)).rejects.toThrow("Audio too large")
    expect(lastBot?.getFileCalls).toBe(0)
    expect(fetchCalls.count).toBe(0)
  })
})

test("Telegram reports a terminal polling rejection after readiness", async () => {
  const adapter = new TelegramAdapter({ token: "local" })
  const failed = Promise.withResolvers<unknown>()
  adapter.onFailure(failed.resolve)
  await adapter.start()
  lastBot!.polling.reject(new Error("polling disconnected"))
  expect(await failed.promise).toMatchObject({ message: "polling disconnected" })
  await adapter.stop()
})
