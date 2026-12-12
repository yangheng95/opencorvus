import { afterEach, expect, test } from "bun:test"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { requireTask } from "@/engine/store"
import { describeTask } from "@/engine/describe"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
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
