import { afterEach, expect, test } from "bun:test"
import { agentCoordinationHandoffResult } from "@/agent/runner"
import { renderTaskExecutionFact } from "@/engine/describe"
import { Identifier } from "@/id/id"
import { ORCHESTRATOR_INSTRUCTIONS } from "@/orchestrator/agent"
import { projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { PARTICIPANT_MESSAGE_LANGUAGE } from "@/prompt/fragments/participant-message-language"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { apportionIntegerTokens } from "@/session/context-composition"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

test("scheduler exports retain prompt composition, token apportionment and coordination identity", () => {
  expect(apportionIntegerTokens(11, [1, 0, 1, 2])).toEqual([3, 0, 3, 5])
  expect(ORCHESTRATOR_INSTRUCTIONS).toContain(PARTICIPANT_MESSAGE_LANGUAGE)
  expect(renderTaskExecutionFact({ taskID: "example", activityStatus: "running" })).toContain(
    "task_id=example; activity_status=running",
  )
  const coordinationHandoff = { requestID: "question", dispatchLineageID: "first" }
  expect(agentCoordinationHandoffResult({ session: { id: "worker" }, coordinationHandoff })).toEqual({
    ...coordinationHandoff,
    outcome: "coordination_handoff",
    sessionID: "worker",
  })
})

test("message projection, standby wake and managed handoff retain one persisted input", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Wake" })
      const id = Identifier.ascending("message")
      const parts = ["  first", "second"].map((text) => ({
        id: Identifier.ascending("part"),
        sessionID,
        messageID: id,
        type: "text" as const,
        kind: "user_content" as const,
        text,
      }))
      await Session.persistMessage({
        info: {
          id,
          sessionID,
          author: "user",
          agent: "chat",
          role: "user",
          time: { created: Date.now() },
          model: { providerID: "contract", modelID: "local" },
        },
        parts,
      })
      const message = await MessageStore.get({ sessionID, messageID: id })
      const projected = projectPersistedSessionMessage(message)
      expect(projected.info).toMatchObject({ id, sessionID, orderKey: message.info.orderKey })
      expect(projected.parts.map((part) => part.id)).toEqual(parts.map((part) => part.id))
      expect(SubagentRuntime.extractTextHandoff(message)).toBe("  first\n\nsecond")
      const abort = AbortSignal.timeout(5_000)
      await SessionLoop.TestHooks.waitForUserMessage({ sessionID, afterOrderKey: "", abort })
      abort.throwIfAborted()
      expect(MessageStore.latestPosition(sessionID, "user")?.id).toBe(id)
    },
  })
}, 30_000)
