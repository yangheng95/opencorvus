import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { readSessionTerminalReceipt } from "@/session/terminal-receipt"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { configurePermissionProject, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("a terminal subscriber failure preserves the child's committed handoff and live terminal", async () => {
  await using project = await memoryDirectory()
  const model = { providerID: "local-review", modelID: "session-prompt-owner-model" }
  const directory = project.path
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: "Reviewed." }] })
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    await Instance.provide({ directory, fn: async () => {
      ensureTaskMessageProtocolBridge()
      const parent = await Session.create({ kind: "assistant", title: "Parent" })
      const observed: string[] = []
      using listener = { [Symbol.dispose]: Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
        if (properties.status.type !== "terminal") return
        observed.push(properties.status.reason)
        throw new Error("late terminal acknowledgement failed")
      }) }
      const child = await SubagentRuntime.spawn({
        directory, parentID: parent.id, title: "Review", agent: "coding", model, promptText: "Review this change.",
        metadata: { delegation: { kind: "session-local", parentAgent: "coding" } },
        fallbackCancellation: { actor: "runtime", source: "delegate_agent.parent_signal", surface: "agent", reason: "cancel" },
      })
      const result = await SubagentRuntime.awaitResult(child)
      const receipt = readSessionTerminalReceipt(child.session.id, child.inputMessageID)
      expect(result.handoff).toBe("Reviewed.")
      expect(observed).toEqual(["completed"])
      expect(receipt?.status).toMatchObject({ reason: "completed", final_message_id: result.finalMessageID })
      expect(SessionStatus.get(child.session.id)).toEqual(receipt!.status)
    } })
  } finally {
    provider.server.stop(true)
  }
}, 30_000)
