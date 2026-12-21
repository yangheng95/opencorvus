import { expect, test } from "bun:test"
import { ChannelRuntime } from "../src/core"
import type { SessionCoordinator } from "../src/session-coordinator"
import type { SessionEntry } from "../src/contracts"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"

test("completion sends message identities for independent destination reconciliation", async () => {
  const core = new ChannelRuntime() as unknown as {
    session: SessionCoordinator<SessionEntry>
    client: Pick<OpenCorvusClient, "channel">
    handleEvent(event: unknown): Promise<void>
  }
  const commands: unknown[] = []
  core.client = {
    channel: {
      async delivery(request: unknown) {
        commands.push(request)
        return { data: { status: "queued", parts: [] } }
      },
    },
  } as unknown as Pick<OpenCorvusClient, "channel">
  for (const thread of ["one", "two"]) {
    core.session.bind(thread, {
      sessionId: "s",
      channel: "c",
      thread,
      adapter: {
        platform: "slack",
        async start() {},
        async stop() {},
        onMessage() {},
        media: {
          kind: "binary",
          async send() {
            return { receipt: "image" }
          },
        },
        async sendMessage() {
          return { receipt: "message" }
        },
      },
    })
  }
  await core.handleEvent({
    type: "message.updated",
    properties: { info: { id: "m", sessionID: "s", role: "assistant", time: { completed: 1 } } },
  })
  expect(commands).toEqual(
    ["one", "two"].map((thread) => ({
      platform: "slack",
      command: { kind: "mirror", sessionID: "s", messageID: "m", channel: "c", thread },
    })),
  )
})
