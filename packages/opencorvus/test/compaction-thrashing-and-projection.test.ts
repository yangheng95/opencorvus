import { afterEach, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { SessionLoop } from "@/session/loop"
import { CompactionCoverage } from "@/session/compaction-coverage"
import { Identifier } from "@/id/id"
import { requireTask } from "@/engine/store"
import { describeTask } from "@/engine/describe"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function makeAutoCompactionSummary(input: {
  id: string
  sessionID: string
  parentID: string
  created: number
  overflow: boolean
  coveredParts?: ReturnType<typeof CompactionCoverage.snapshot>
}): Message.WithParts {
  return {
    info: {
      id: input.id,
      sessionID: input.sessionID,
      role: "assistant",
      author: "compaction",
      parentID: input.parentID,
      modelID: "gpt-6.2-sol",
      providerID: "openai",
      mode: "compaction",
      agent: "compaction",
      path: { cwd: "/tmp", root: "/tmp" },
      summary: true,
      cost: 0,
      tokens: { total: 40_000, input: 38_000, output: 2_000, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      time: { created: input.created, completed: input.created + 500 },
    },
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID: input.sessionID,
        messageID: input.id,
        type: "text",
        text: "Compacted summary checkpoint.",
        time: { start: input.created, end: input.created + 400 },
      },
      {
        id: Identifier.ascending("part"),
        sessionID: input.sessionID,
        messageID: input.id,
        type: "compaction",
        auto: true,
        overflow: input.overflow,
        ...(input.coveredParts ? { covered_parts: input.coveredParts } : {}),
      },
    ],
  }
}

test("compactionThrashingOverflow distinguishes healthy headroom from saturated post-compaction thrashing", () => {
  const sessionID = Identifier.ascending("session")
  const sourceUserID = Identifier.ascending("message")
  const openAssistantID = Identifier.ascending("message")

  const userMsg: Message.WithParts = {
    info: {
      id: sourceUserID,
      sessionID,
      role: "user",
      agent: "orchestrator",
      model: { providerID: "openai", modelID: "gpt-6.2-sol" },
      time: { created: 1000 },
    },
    parts: [{ id: Identifier.ascending("part"), sessionID, messageID: sourceUserID, type: "text", text: "Continue" }],
  }

  const makeAssistantWithBaseStep = (baseTotalTokens: number, toolCalls: number): Message.WithParts => ({
    info: {
      id: openAssistantID,
      sessionID,
      role: "assistant",
      author: "orchestrator",
      parentID: sourceUserID,
      modelID: "gpt-6.2-sol",
      providerID: "openai",
      mode: "orchestrator",
      agent: "orchestrator",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { total: baseTotalTokens, input: baseTotalTokens, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      finish: "tool-calls",
      time: { created: 2000 },
    },
    parts: [
      ...Array.from({ length: toolCalls }, (_, idx) => ({
        id: Identifier.ascending("part"),
        sessionID,
        messageID: openAssistantID,
        type: "tool" as const,
        callID: `call-${idx}`,
        tool: "read_agent_message",
        state: {
          status: "completed" as const,
          input: {},
          output: "ok",
          title: "read",
          metadata: {},
          time: { start: 5000 + idx, end: 5001 + idx },
        },
      })),
      {
        id: Identifier.ascending("part"),
        sessionID,
        messageID: openAssistantID,
        type: "step-finish",
        reason: "tool-calls",
        cost: 0,
        tokens: { total: baseTotalTokens, input: baseTotalTokens, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    ],
  })

  const c1 = makeAutoCompactionSummary({
    id: Identifier.ascending("message"),
    sessionID,
    parentID: sourceUserID,
    created: 3000,
    overflow: true,
  })
  const c2 = makeAutoCompactionSummary({
    id: Identifier.ascending("message"),
    sessionID,
    parentID: sourceUserID,
    created: 4000,
    overflow: true,
  })

  // Healthy post-compaction headroom (100K vs 230.4K limit -> >56% free) continues normally.
  const healthy = SessionLoop.compactionThrashingOverflow({
    messages: [userMsg, c1, c2, makeAssistantWithBaseStep(100_000, 1)],
    sourceUserMessageID: sourceUserID,
    overflowLimit: 230_400,
  })
  expect(healthy.thrashing).toBe(false)
  expect(healthy.completedAutoCount).toBe(2)

  // Saturated post-compaction base prompt (226.3K vs 230.4K limit -> <2% free) trips circuit breaker.
  const saturated = SessionLoop.compactionThrashingOverflow({
    messages: [userMsg, c1, c2, makeAssistantWithBaseStep(226_300, 1)],
    sourceUserMessageID: sourceUserID,
    overflowLimit: 230_400,
  })
  expect(saturated.thrashing).toBe(true)
  expect(saturated.postCompactionBaseTokens).toBe(226_300)
  expect(saturated.reason).toContain("minimum headroom")

  // Three consecutive overflow compactions with <= 2 tool calls also trip the repeat cap.
  const c3 = makeAutoCompactionSummary({
    id: Identifier.ascending("message"),
    sessionID,
    parentID: sourceUserID,
    created: 4500,
    overflow: true,
  })
  const repeatedOverflow = SessionLoop.compactionThrashingOverflow({
    messages: [userMsg, c1, c2, c3, makeAssistantWithBaseStep(120_000, 1)],
    sourceUserMessageID: sourceUserID,
    overflowLimit: 230_400,
  })
  expect(repeatedOverflow.thrashing).toBe(true)
  expect(repeatedOverflow.completedOverflowCount).toBe(3)
})

test("describeTask keeps only terminal specialist message refs and orphaned completed tool-call refs", async () => {
  await using project = await memoryProject("describe-projection-bound")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = await createEngineGitCheckpointTask({
        projectPath: project.path,
        title: "Bounded projection verification",
      })
      const rootSessionID = requireTask(taskID).session_id!
      const workerSession = await Session.create({
        title: "Worker slice",
        parentID: rootSessionID,
        kind: "delegated-worker",
      })
      const now = Date.now()

      const workerUserID = Identifier.ascending("message")
      await Session.updateMessage({
        id: workerUserID,
        sessionID: workerSession.id,
        role: "user",
        author: "orchestrator",
        agent: "implementation-engineer",
        model: { providerID: "openai", modelID: "gpt-6.2-sol" },
        time: { created: now + 1 },
      })

      // 1. Intermediate completed assistant step (`finish: "tool-calls"`) + its completed tool call.
      const stepMsgID = Identifier.ascending("message")
      const stepMsgBase = {
        id: stepMsgID,
        sessionID: workerSession.id,
        role: "assistant" as const,
        author: "agent" as const,
        parentID: workerUserID,
        modelID: "gpt-6.2-sol",
        providerID: "openai",
        mode: "build",
        agent: "implementation-engineer",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 1000, input: 900, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "tool-calls",
      }
      await Session.updateMessage({ ...stepMsgBase, time: { created: now + 2 } })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: workerSession.id,
        messageID: stepMsgID,
        type: "tool",
        callID: "call-covered",
        tool: "read",
        state: {
          status: "completed",
          input: { path: "README.md" },
          output: "ok",
          title: "read",
          metadata: {},
          time: { start: now + 2, end: now + 3 },
        },
      })
      await Session.updateMessage({ ...stepMsgBase, time: { created: now + 2, completed: now + 3 } })

      // 2. Terminal worker report (`finish: "stop"`).
      const finalMsgID = Identifier.ascending("message")
      await Session.updateMessage({
        id: finalMsgID,
        sessionID: workerSession.id,
        role: "assistant",
        author: "agent",
        parentID: workerUserID,
        modelID: "gpt-6.2-sol",
        providerID: "openai",
        mode: "build",
        agent: "implementation-engineer",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 1200, input: 1000, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
        finish: "stop",
        time: { created: now + 4, completed: now + 5 },
      })

      // 3. Interrupted/incomplete worker assistant message carrying a genuinely orphaned completed tool call.
      const orphanedMsgID = Identifier.ascending("message")
      await Session.updateMessage({
        id: orphanedMsgID,
        sessionID: workerSession.id,
        role: "assistant",
        author: "agent",
        parentID: workerUserID,
        modelID: "gpt-6.2-sol",
        providerID: "openai",
        mode: "build",
        agent: "implementation-engineer",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 500, input: 450, output: 50, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: now + 6 },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: workerSession.id,
        messageID: orphanedMsgID,
        type: "tool",
        callID: "call-orphaned",
        tool: "bash",
        state: {
          status: "completed",
          input: { command: "bun test" },
          output: "passed",
          title: "bash",
          metadata: {},
          time: { start: now + 6, end: now + 7 },
        },
      })

      const desc = await describeTask(taskID)
      expect(desc.agent_message_refs?.map((entry) => entry.message_id)).toEqual([finalMsgID])
      expect(desc.completed_tool_call_refs?.map((entry) => entry.call_id)).toEqual(["call-orphaned"])
    },
  })
})
