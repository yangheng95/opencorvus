import { afterEach, expect, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { computerOutput } from "@/provider/computer-tool"
import { Message } from "@/session/message"
import { RequestBudget } from "@/session/request-budget"
import { AttachmentStore } from "@/storage/attachment-store"
import { checks, conversation, metadata, model, pixels, screenshotInput, target } from "../fixture/openai-computer"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("native JSON keeps the same text cost for a short and a 131072-character image", () => {
  const estimate = (length: number) =>
    RequestBudget.estimateModelMessagePayload([
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call",
            toolName: "computer_act",
            output: computerOutput("data:image/png;base64," + "A".repeat(length), checks),
          },
        ],
      },
    ])
  expect(estimate(131072)).toEqual(estimate(16))
  expect(estimate(131072)).toMatchObject({ mediaCounts: { image: 1 }, mediaTokensEst: 1600 })
})

test("latest native observation and two historical images share the cross-turn budget", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { assistant, session } = await conversation()
      const file = await AttachmentStore.write(Instance.project.id, pixels, "image/png", "computer.png")
      const history = Array.from({ length: 5 }, (_, index) => {
        const messageID = Identifier.ascending("message")
        const owner = { sessionID: session.id, messageID }
        const callID = "call_" + index
        return Message.WithParts.parse({
          info: { ...assistant, id: messageID },
          parts: [
            {
              ...owner,
              type: "tool",
              id: Identifier.ascending("part"),
              tool: "computer_act",
              callID,
              metadata: metadata(callID),
              state: {
                status: "completed",
                input: screenshotInput,
                title: "Desktop",
                output: "Observed",
                time: { start: 1, end: 2 },
                metadata: {
                  ok: true,
                  acknowledgedSafetyChecks: checks,
                  computer: {
                    sessionId: target.desktopSessionId,
                    snapshotId: "snap_" + index,
                    screenshot: { attachmentUrl: file.url },
                  },
                },
                attachments: [{ ...owner, id: Identifier.ascending("part"), type: "file", ...file }],
              },
            },
          ],
        })
      })
      const { messages, toolResults } = await Message.toModelProjection(history, model)
      expect(RequestBudget.estimateModelMessagePayload(messages)).toMatchObject({
        mediaCounts: { image: 3 },
        mediaTokensEst: 4800,
      })
      expect(Array.from(toolResults.values(), (value) => value.part.callID)).toEqual(["call_2", "call_3", "call_4"])
      const first = messages[0]?.content
      if (!Array.isArray(first) || first[0]?.type !== "text") throw new Error("Expected a historical receipt")
      expect(JSON.parse(first[0].text)).toMatchObject({
        delivery: "reference_only",
        reason: "historical_screenshot_budget",
        attachments: [file.url],
      })
    },
  })
})
