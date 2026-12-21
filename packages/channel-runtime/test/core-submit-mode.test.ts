import { describe, expect, mock, test } from "bun:test"
import type { ChannelAdapter, IncomingMessage } from "../src/adapter"
import { sdkMock } from "./sdk-mock"

mock.module("@opencorvus-ai/sdk", () => sdkMock)

const { ChannelRuntime } = await import("../src/core")

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function adapter(sent: string[] = []): ChannelAdapter {
  return {
    platform: "slack",
    start: async () => {},
    stop: async () => {},
    sendMessage: async (_channel, _thread, text) => {
      sent.push(text)
      return { receipt: "accepted" }
    },
    media: { kind: "binary", async send() { return { receipt: "accepted" } } },
    onMessage: () => {},
  }
}

function incoming(text: string, thread = "T1", id = `event-${text}`): IncomingMessage {
  return {
    id,
    platform: "slack",
    channel: "C1",
    thread,
    user: "U1",
    text,
  }
}

describe("durable channel submission", () => {
  test("the registered adapter dispatches independent conversations and sequences each one", async () => {
    let receive!: (msg: IncomingMessage) => Promise<void>
    const owner = adapter()
    owner.onMessage = (handler) => {
      receive = handler
    }
    const gates = new Map<string, ReturnType<typeof deferred<{ data: unknown }>>>()
    const calls: string[] = []
    const runtime = new ChannelRuntime({ directory: process.cwd() }).register(owner)
    await runtime.start()
    const core = runtime as unknown as { client: { channel: { message(input: { thread: string }): Promise<unknown> } } }
    core.client.channel.message = async (input) => {
      calls.push(input.thread)
      if (calls.length > 2) return { data: {} }
      const gate = deferred<{ data: unknown }>()
      gates.set(input.thread, gate)
      return gate.promise
    }

    const first = receive(incoming("one", "T1"))
    const next = receive(incoming("next", "T1"))
    const second = receive(incoming("two", "T2"))
    while (calls.length < 2) await Bun.sleep(1)
    expect(calls).toEqual(["T1", "T2"])
    gates.get("T2")!.resolve({ data: {} })
    await second
    gates.get("T1")!.resolve({ data: {} })
    await Promise.all([first, next])
    expect(calls).toEqual(["T1", "T2", "T1"])
    await runtime.stop()
  })
})
