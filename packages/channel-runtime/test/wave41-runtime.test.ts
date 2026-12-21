import { providerFailure, DeliveryRejectedError } from "../src/adapter"
import { expect, test } from "bun:test"
import { ChannelRuntime, AdapterRegistrationConflict } from "../src/core"
import { bootstrapChannelRuntime } from "../src/bootstrap"
import { PollFailure, PollRetry } from "../src/adapters/poll-retry"
import { splitText } from "../src/message-formatter"
import { GoogleGeminiProvider, IncompleteTranscriptionError } from "../src/stt/providers/google-gemini"
import { SessionCoordinator } from "../src/session-coordinator"

test("valid adapters retain their options beside malformed optional channels", async () => {
  const input = {
    OPENCORVUS_PROJECT_DIR: "D:/project/one",
    DISCORD_BOT_TOKEN: "local",
    LINE_WEBHOOK_PORT: " ",
    SLACK_CHANNEL_ID: "one",
  }
  const first = await bootstrapChannelRuntime({ env: input })
  input.SLACK_CHANNEL_ID = "two"
  input.OPENCORVUS_PROJECT_DIR = "D:/project/two"
  const second = await bootstrapChannelRuntime({ env: input })
  try {
    expect(first.adapterNames).toEqual(["discord"])
    expect(first.diagnostics).toMatchObject([{ channel: "line", code: "invalid_webhook_port" }])
    const options = (runtime: ChannelRuntime) =>
      (runtime as unknown as { options: { mirrorChannel: string; directory: string } }).options
    expect(
      [first, second].map(({ runtime }) => [
        options(runtime).directory,
        options(runtime).mirrorChannel,
        Object.isFrozen(options(runtime)),
      ]),
    ).toEqual([
      ["D:/project/one", "one", true],
      ["D:/project/two", "two", true],
    ])
    expect(() =>
      first.runtime.register({
        platform: "discord",
        async start() {},
        async stop() {},
        async sendMessage() { return { receipt: "accepted" } },
        media: { kind: "binary", async send() { return { receipt: "accepted" } } },
        onMessage() {},
      }),
    ).toThrow(AdapterRegistrationConflict)
  } finally {
    await first.runtime.stop()
    await second.runtime.stop()
  }
})

test("a cleanly framed but unfinished Gemini transcript has a typed error", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response('data: {"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}\n\n', {
        headers: { "Content-Type": "text/event-stream" },
      })
    },
  })
  try {
    const provider = new GoogleGeminiProvider({ model: "test", baseURL: server.url.origin })
    await expect(provider.transcribe({ data: Buffer.from("abc"), mime: "audio/ogg", size: 3 })).rejects.toBeInstanceOf(
      IncompleteTranscriptionError,
    )
  } finally {
    await server.stop(true)
  }
})

test("polling uses bounded jitter, retry hints, terminal errors and a reset on success", async () => {
  const schedule: number[] = []
  const controller = new AbortController()
  const retry = new PollRetry(
    controller.signal,
    () => 0.5,
    async (ms) => {
      schedule.push(ms)
    },
  )
  await retry.wait()
  await retry.wait()
  await retry.wait(new PollFailure(new Response(null, { status: 429, headers: { "Retry-After": "9" } })))
  for (let i = 0; i < 9; i++) await retry.wait()
  expect(schedule.slice(0, 3)).toEqual([750, 1500, 9000])
  expect(schedule.at(-1)).toBe(45000)
  retry.reset()
  await retry.wait()
  expect(schedule.at(-1)).toBe(750)
  await expect(retry.wait(new PollFailure(new Response(null, { status: 403 })))).rejects.toBeInstanceOf(PollFailure)
  const pending = new PollRetry(controller.signal).wait()
  controller.abort()
  await pending
  expect(controller.signal.aborted).toBe(true)
})

test("message chunks preserve meaningful leading whitespace and Unicode boundaries", () => {
  expect(splitText("\nabcdefgh", 4)).toEqual(["\nabc", "defg", "h"])
  const text = "中文🎤\nline\n\nend"
  expect(splitText(text, 5).join("")).toBe(text)
})

test("the reverse projection keeps the most recent 512 destinations", () => {
  const coordinator = new SessionCoordinator<{ sessionId: string; index: number }>()
  for (let index = 0; index < 650; index++) coordinator.bind(String(index), { index, sessionId: "session" })
  const sessions = coordinator.findSessions("session")
  expect([sessions.length, sessions[0]!.index, sessions.at(-1)!.index]).toEqual([512, 138, 649])
})

test("provider rejections and ambiguous upstream timeouts have distinct delivery dispositions", async () => {
  const rejection = await providerFailure(new Response("throttled", { status: 429 }), "Matrix send")
  const interrupted = await providerFailure(new Response("timeout", { status: 504 }), "Matrix send")
  expect(rejection).toBeInstanceOf(DeliveryRejectedError)
  expect(interrupted).toMatchObject({ name: "Error", message: "Matrix send failed: 504 timeout" })
})
