import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { ChannelAdapter, MessageHandler } from "../src/adapter"

// Local adapter/SDK-boundary qualification, not a real external channel or model.
let globalCalls: string[] = []
let pendingParts: unknown[] = []
let runtimeDirectory: string | undefined
let permissionMode = false
let emitReady = Promise.withResolvers<void>()
let sent = Promise.withResolvers<void>()
const current = {
  id: "per_current",
  projectID: "project-public",
  sessionID: "session_contract",
  messageID: "message-public",
  toolCallID: "call-public",
  mode: "ask",
  policyRevision: "captured",
  providerKind: "builtin",
  providerID: "builtin",
  providerDigest: "fixture",
  toolName: "write",
  effectClass: "write_local",
  scopeVersion: "2",
  scope: { resource: { paths: ["public.txt"] } },
  fingerprint: "captured",
  projectGrantEligible: false,
  choices: ["allow_once", "deny"],
  summary: "Canonical public scope",
  timeCreated: 1,
}
async function* eventStream() {
  yield { directory: runtimeDirectory, payload: { type: "server.connected", properties: {} } }
  if (!permissionMode) return
  await emitReady.promise
  yield { directory: join(runtimeDirectory!, "unrelated"), payload: { type: "permission.asked", properties: current } }
  yield {
    directory: runtimeDirectory,
    payload: { type: "permission.asked", properties: { ...current, id: "per_settled", summary: "Old scope" } },
  }
  yield {
    directory: runtimeDirectory,
    payload: { type: "permission.asked", properties: { ...current, summary: "Earlier display observation" } },
  }
}
function stubClient() {
  return {
    global: {
      event: async () => {
        globalCalls.push("global.event")
        return { stream: eventStream() }
      },
    },
    channel: {
      message: async () => ({ data: { kind: "interaction", message: "ack" } }),
      delivery: async ({ command }: Parameters<OpenCorvusClient["channel"]["delivery"]>[0]) => {
        if (command.kind === "pending") {
          const parts = pendingParts.splice(0, 1)
          return { data: { status: "page", parts } }
        }
        if (command.kind === "begin") return { data: { status: "claimed", attempt: "a" } }
        return { data: { status: "confirmed" } }
      },
    },
  }
}
mock.module("@opencorvus-ai/sdk", () => ({
  createOpenCorvus: async () => ({ client: stubClient(), server: { url: "http://127.0.0.1:0", close() {} } }),
  createOpenCorvusClient: () => stubClient(),
}))
const { ChannelRuntime } = await import("../src/core")
beforeEach(() => {
  globalCalls = []
  pendingParts = []
  permissionMode = false
  emitReady = Promise.withResolvers<void>()
  sent = Promise.withResolvers<void>()
})
afterEach(async () => {
  if (runtimeDirectory) {
    await rm(runtimeDirectory, { recursive: true, force: true })
    runtimeDirectory = undefined
  }
})

describe("Channel runtime canonical pending projection", () => {
  test("server-only embedding opens the cross-instance event stream and returns its actual channel receipt", async () => {
    runtimeDirectory = await mkdtemp(join(tmpdir(), "opencorvus-channel-global-event-"))
    const runtime = new ChannelRuntime({ directory: runtimeDirectory })
    try {
      expect(await runtime.start()).toEqual({ channels: [], failedChannels: [] })
      expect(globalCalls).toEqual(["global.event"])
    } finally {
      await runtime.stop()
    }
  })

  test("a pending permission wake delivers the canonical server notice to the bound adapter", async () => {
    runtimeDirectory = await mkdtemp(join(tmpdir(), "opencorvus-channel-current-permission-"))
    permissionMode = true
    let receive: MessageHandler | undefined
    const messages: Array<{ channel: string; thread: string; text: string }> = []
    const adapter: ChannelAdapter = {
      platform: "slack",
      async start() {},
      async stop() {},
      async sendMessage(channel, thread, text) {
        messages.push({ channel, thread, text })
        sent.resolve()
        return { receipt: "notification-1" }
      },
      media: { kind: "binary", async send() { return { receipt: "accepted" } } },
      onMessage(handler) {
        receive = handler
      },
    }
    const runtime = new ChannelRuntime({ directory: runtimeDirectory, sharedMode: false })
    runtime.register(adapter)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      expect(await runtime.start()).toEqual({ channels: ["slack"], failedChannels: [] })
      await receive!({
        id: "public-input",
        platform: "slack",
        channel: "public-channel",
        thread: "public-thread",
        user: "public-user",
        text: "Public input",
      })
      pendingParts.push({
        id: 1,
        channel: "public-channel",
        reply_to: "public-thread",
        part: {
          kind: "text",
          text: "Permission: write\nCanonical public scope\nAvailable permission replies: allow, reject.",
        },
      })
      emitReady.resolve()
      await Promise.race([
        sent.promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("Current adapter notice exceeded 5000ms")), 5000)
        }),
      ])
      expect(messages).toEqual([
        {
          channel: "public-channel",
          thread: "public-thread",
          text: "Permission: write\nCanonical public scope\nAvailable permission replies: allow, reject.",
        },
      ])
    } finally {
      if (timer) clearTimeout(timer)
      emitReady.resolve()
      await runtime.stop()
    }
  }, 10000)
})
