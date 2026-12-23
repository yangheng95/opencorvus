import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { recoverCompletedToolResult } from "@/session/tool-result-recovery"
import { AttachmentStore } from "@/storage/attachment-store"
import {
  checks,
  computerStream,
  conversation,
  metadata,
  model,
  pixels,
  screenshotInput,
  target,
} from "../fixture/openai-computer"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function runningCall() {
  const { assistant, session } = await conversation()
  await Session.updateMessage(assistant)
  const running = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: session.id,
    messageID: assistant.id,
    type: "tool",
    tool: "computer_act",
    callID: "call_restart",
    metadata: metadata("call_restart"),
    state: { status: "running", time: { start: Date.now() }, input: screenshotInput },
  })
  if (running.type !== "tool") throw new Error("Expected running computer request")
  return running
}

test("reopen after durable approval and execution restores the attachment and stateless native call pair", async () => {
  await using project = await memoryProject()
  const directory = project.path
  const part = await Instance.provide({
    directory,
    fn: async () => {
      const running = await runningCall()
      const projectID = Instance.project.id
      const file = await AttachmentStore.write(projectID, pixels, "image/png", "desktop.png")
      const stop = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
        await PermissionAuthority.replyUser({
          requestID: properties.id,
          decision: "allow_once",
          userInput: { surface: "panel", text: "Confirm both" },
        })
      })
      try {
        await PermissionAuthority.authorizeAndExecute(
          {
            projectID,
            sessionID: running.sessionID,
            messageID: running.messageID,
            toolPartID: running.id,
            toolCallID: running.callID,
            providerKind: "builtin",
            toolName: running.tool,
            providerID: running.tool,
            args: {
              session_id: target.desktopSessionId,
              snapshot_id: target.observationId,
              actions: [{ kind: "screenshot" }],
              pendingSafetyChecks: checks,
            },
          },
          async (acknowledgedSafetyChecks) => ({
            title: "Observed",
            output: "Captured",
            attachments: [{ type: "file", ...file }],
            metadata: {
              ok: true,
              acknowledgedSafetyChecks,
              computer: {
                sessionId: target.desktopSessionId,
                snapshotId: "snap-2",
                screenshot: { attachmentUrl: file.url },
              },
            },
          }),
        )
      } finally {
        stop()
      }
      return running
    },
  })
  await Instance.disposeAll()
  await Instance.provide({
    directory,
    fn: async () => {
      const get = () => MessageStore.get({ sessionID: part.sessionID, messageID: part.messageID })
      const [pending] = (await get()).parts
      if (pending?.type !== "tool") throw new Error("Expected persisted tool")
      expect(pending.state.status).toBe("running")
      const recovered = await recoverCompletedToolResult(pending)
      expect(recovered?.state).toMatchObject({
        status: "completed",
        metadata: { acknowledgedSafetyChecks: checks },
        attachments: [{ url: expect.stringMatching(/^\/attachment\//) }],
      })
      const messages = await Message.toModelMessages([await get()], model)
      const [archive] = await Message.toModelMessages([await get()], model, { nativeComputer: false })
      const record = Array.isArray(archive?.content) && archive.content[0]
      if (!record || record.type !== "text") throw new Error("Expected historical transcript")
      expect(JSON.parse(record.text)).toMatchObject({
        status: "completed",
        delivery: "reference_only",
        reason: "protocol_change",
      })
      const { body } = await computerStream(messages, [{ type: "screenshot" }])
      expect(body).toMatchObject({
        store: false,
        input: [
          {
            type: "computer_call",
            id: "item_call_restart",
            call_id: "call_restart",
            status: "completed",
            actions: [{ type: "screenshot" }],
            pending_safety_checks: checks,
          },
          {
            type: "computer_call_output",
            call_id: "call_restart",
            acknowledged_safety_checks: checks,
            output: {
              type: "computer_screenshot",
              detail: "original",
              image_url: "data:image/png;base64," + pixels.toString("base64"),
            },
          },
        ],
      })
    },
  })
})

test.each(["operator denied", "control revoked after click", "unknown outcome after restart"])(
  "native terminal receipt records %s",
  async (reason) => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const part = await runningCall()
        const failure = toolFailureCauseFromUnknown({
          error: new Error(reason),
          classification: "tool-execution",
          originSite: "session.processor.tool-error",
        })
        await Session.updatePart({
          ...part,
          state: {
            input: part.state.input,
            status: "error",
            failure,
            time: { start: part.state.time.start, end: Date.now() },
          },
        })
        const stored = await MessageStore.get({ sessionID: part.sessionID, messageID: part.messageID })
        expect(stored.parts[0]).toMatchObject({ state: { status: "error", failure } })
        const [turn] = await Message.toModelMessages([stored], model)
        const receipt = Array.isArray(turn?.content) && turn.content[0]
        if (!receipt || receipt.type !== "text") throw new Error("Expected native terminal record")
        expect(JSON.parse(receipt.text)).toMatchObject({
          callID: part.callID,
          status: "error",
          failure: { message: reason },
        })
      },
    })
  },
)

test("computer_call_output omits acknowledged_safety_checks on wire when approved list is empty", async () => {
  const { computerOutput } = await import("@/provider/computer-tool")
  const imageUrl = "data:image/png;base64," + pixels.toString("base64")
  const output = computerOutput(imageUrl, [])
  expect(output).toEqual({
    type: "json",
    value: {
      output: { type: "computer_screenshot", imageUrl, detail: "original" },
    },
  })
  const { body } = await computerStream(
    [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "computer_act",
            toolCallId: "call_clean",
            input: { status: "completed", actions: [{ type: "screenshot" }], pendingSafetyChecks: [] },
            providerOptions: { openai: { itemId: "item_call_clean" } },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolName: "computer_act",
            toolCallId: "call_clean",
            output,
          },
        ],
      },
    ],
    [{ type: "screenshot" }],
  )
  const outputItem = (body.input as Array<Record<string, unknown>>).find((item) => item.type === "computer_call_output")
  expect(outputItem).toEqual({
    type: "computer_call_output",
    call_id: "call_clean",
    output: {
      type: "computer_screenshot",
      detail: "original",
      image_url: imageUrl,
    },
  })
})
