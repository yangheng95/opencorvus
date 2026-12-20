import { expect, test } from "bun:test"
import { ChannelRuntime } from "../src/core"
import type { SessionCoordinator } from "../src/session-coordinator"
import type { SessionEntry } from "../src/contracts"

test("completion flushes the latest revision of each text part in part ID order", async () => {
  const core = new ChannelRuntime() as unknown as {
    session: SessionCoordinator<SessionEntry>
    handleEvent(event: unknown): Promise<void>
  }
  const sent: string[] = []
  core.session.bind("key", {
    sessionId: "s",
    channel: "c",
    thread: "t",
    adapter: {
      platform: "slack",
      async start() {},
      async stop() {},
      onMessage() {},
      media: { kind: "binary", async send() {} },
      async sendMessage(_channel, _thread, text) {
        sent.push(text)
      },
    },
  })
  for (const [id, text] of [
    ["p2", "world"],
    ["p1", "preliminary"],
    ["p1", "hello"],
  ]) {
    await core.handleEvent({
      type: "message.part.updated",
      properties: { part: { id, type: "text", sessionID: "s", messageID: "m", text } },
    })
  }
  await core.handleEvent({
    type: "message.updated",
    properties: { info: { id: "m", sessionID: "s", role: "assistant", time: { completed: 1 } } },
  })
  expect(sent).toEqual(["hello\nworld"])
})
