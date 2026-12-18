import { afterEach, expect, test } from "bun:test"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { Config } from "@/config/config"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { recordDispatchSettlement } from "@/engine/dispatch-settlement"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionContextDiagnostics } from "@/session/context-diagnostics"
import { Database } from "@/storage/db"
import {
  projectSelectedDispatchReportQuotes,
  readAgentMessages,
  TaskEvidenceSourceError,
} from "@/tool/read-agent-message"
import type { EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { persistEstablishedTask } from "./fixture/engine-task"
import { materializeTestDispatchCreatorOccurrence, recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { recordTestSettledWorkerReport } from "./fixture/settled-worker-report"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("selected report projection preserves exact cross-Session sources, bounded text and deferred identities", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const config = Config.Info.parse({
        prompt_profile: { active: "base" },
      })
      const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
        projectDirectory: project.path,
        config,
      })
      const workerCapability = await PromptProfileResolver.resolveWorkerCapability({
        projectDirectory: project.path,
        config,
        packageRevision: scheduler.packageRevision,
        agentID: "base-tester",
      })
      const taskID = Identifier.ascending("task")
      const root = Session.prepareRootNext({
        kind: "root",
        directory: project.path,
        title: "Report projection",
        metadata: { configOverlay: { prompt_profile: { active: scheduler.packageRevision.id } } },
      })
      const now = Date.now()
      persistEstablishedTask({
        taskID,
        rootSession: root,
        now,
        title: "Report projection",
        request: "Verify original business obligations.",
        productPillar: "work",
        source: "test",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision: scheduler.packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: project.path,
          packageRevisionSHA256: scheduler.packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      const locators: EvidenceLocator[] = []
      const finals: Extract<EvidenceLocator, { source: "session_message" }>[] = []
      const originalTexts: string[] = []
      const requestSizes: number[] = []
      for (let index = 0; index < 9; index++) {
        const worker = await Session.create({ kind: workerCapability.identity.sessionKind, parentID: root.id, title: `Reviewer ${index}` })
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: worker.id,
          role: "user",
          author: "orchestrator",
          time: { created: now + index * 10 + 1 },
          agent: "base-tester",
          model: { providerID: "test", modelID: "test" },
        })
        const control = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: worker.id, messageID: input.id,
          type: "text", kind: "user_content", text: "Verify original business obligations.",
        })
        const final = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: worker.id,
          parentID: input.id,
          role: "assistant",
          author: "base-tester",
          agent: "base-tester",
          providerID: "test",
          modelID: "test",
          time: { created: now + index * 10 + 2 },
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (final.role !== "assistant") throw new Error("Expected the worker's assistant report")
        const text = index === 8
          ? "原".repeat(1100) + "🪶".repeat(25) + "字" + "尾".repeat(450)
          : `Source ${index}: observed fields and unresolved interpretation. ${"record ".repeat(1200)}`
        originalTexts.push(text)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: worker.id,
          messageID: final.id,
          type: "text",
          text,
        })
        await Session.updateMessage({
          ...final,
          time: { ...final.time, completed: now + index * 10 + 3 },
          finish: "stop",
        })
        const dispatch = {
          origin: createDispatchLineageOrigin({
            taskID,
            orchestratorSessionID: root.id,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"),
            toolCallID: "review",
            targetAgentID: workerCapability.identity.agentID,
            projectedWorkerIdentity: workerCapability.identity,
            workScope: { kind: "task" },
            adapterInput: {},
            workflowNodeID: null,
            workflowBinding: selectedWorkflowBinding({
              projection: { packageRevision: scheduler.packageRevision, virtualWorkflows: scheduler.virtualWorkflows },
              workflowID: null,
            }),
          }),
          childSessionID: worker.id,
          now: now + index * 10 + 4,
        }
        const toolInput = { instruction: "Review " + "item ".repeat(index + 1) }
        requestSizes.push(JSON.stringify(toolInput).length)
        materializeTestDispatchCreatorOccurrence(dispatch, { toolInput })
        const lineage = recordTestDispatchLineage(dispatch)
        await recordTestSettledWorkerReport({
          taskID, rootSessionID: root.id, worker, capability: workerCapability,
          inputMessageID: input.id, controlPartID: control.id, finalMessageID: final.id, dispatchID: lineage.dispatchID,
          workflowBinding: lineage.payload.workflow_binding, request: "Verify original business obligations.",
        })
        recordDispatchSettlement({
          taskID,
          dispatchID: lineage.dispatchID,
          outcome: DispatchOutcome.terminal({ sessionID: worker.id, finalMessageID: final.id }),
          now: now + index * 10 + 5,
        })
        const locator = { source: "session_message" as const, session_id: worker.id, message_id: final.id }
        finals.push(locator)
        locators.push(locator)
        if (index === 0) locators.push({ source: "session_message", session_id: worker.id, message_id: input.id })
      }
      const result = (await projectSelectedDispatchReportQuotes(taskID, locators))!
      expect(
        result.reports.map((report) => ({
          source: "session_message",
          session_id: report.session_id,
          message_id: report.message_id,
        })),
      ).toEqual(finals.slice(0, 8))
      expect(new Set(result.reports.map((report) => report.session_id)).size).toBe(8)
      expect(result.reports.reduce((total, report) => total + report.text.content.length, 0)).toBe(30000)
      expect(result.reports.map((report) => report.text.content)).toEqual(
        originalTexts.slice(0, 8).map((text) => text.slice(0, 3750)),
      )
      expect(result.reports.map((report) => report.text.next_offset)).toEqual(Array(8).fill(3750))
      expect(result.deferred_sources).toEqual([{ kind: "dispatch_result", message_id: finals[8]!.message_id }])
      const attribution = async () => {
        const { subagents } = (await SessionContextDiagnostics.inspect(root.id)).composition.subagentDetail
        const attributed = new Map(subagents.map(child => [child.sessionID, child.parentContextChars]))
        return finals.map(final => attributed.get(final.session_id))
      }
      expect(await attribution()).toEqual(requestSizes)
      const request = await Session.updateMessage({
        sessionID: root.id, id: Identifier.ascending("message"), role: "user", author: "user", agent: "orchestrator",
        model: { providerID: "test", modelID: "test" }, time: { created: Date.now() },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID: root.id, messageID: request.id, type: "text", text: "Review the reports.",
      })
      const reader = await Session.updateMessage({
        sessionID: root.id, id: Identifier.ascending("message"), parentID: request.id,
        role: "assistant", author: "orchestrator", agent: "orchestrator", providerID: "test", modelID: "test",
        time: { created: Date.now() }, path: { cwd: project.path, root: project.path },
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      })
      if (reader.role !== "assistant") throw new Error("Expected the report reader")
      const readEvidence = async (callID: string, input: Record<string, unknown>) => {
        const start = Date.now()
        const output = await readAgentMessages(taskID, input)
        await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: root.id, messageID: reader.id,
          type: "tool", tool: "read_agent_message", callID,
          state: {
            status: "completed", input, output, title: "Task participant evidence", metadata: {},
            time: { start, end: Math.max(start + 1, Date.now()) },
          },
        })
        return { output, chars: JSON.stringify(input).length + output.length }
      }
      const full = await readEvidence("reports", { sources: [result.reports[0]!.source, ...result.deferred_sources] })
      const read = JSON.parse(full.output)
      expect(read.messages.map((message: { text: string[] }) => message.text)).toEqual([
        [originalTexts[0]],
        [originalTexts[8]],
      ])
      const short = (await projectSelectedDispatchReportQuotes(taskID, [finals[8]!]))!
      const { output: serialized, chars: single } = await readEvidence("digest", {
        mode: "digest", sources: result.deferred_sources,
      })
      const digest = JSON.parse(serialized)
      expect(digest.digests[0]).toMatchObject({
        message_id: finals[8]!.message_id,
        text_part_ids: short.reports[0]!.text_part_ids,
        text_digest: { truncated: true, total_chars: 1601 },
        tool_summary: { total_calls: 0, completed_calls: 0, error_calls: 0 },
      })
      expect(digest.digests[0].text_digest.text.length).toBeLessThanOrEqual(1600)
      expect(serialized).toBe(JSON.stringify(digest))
      expect(short.reports[0]!.text).toMatchObject({
        content: originalTexts[8],
        next_offset: null,
        end: originalTexts[8]!.length,
      })
      const wrongSession = { ...finals[0]!, session_id: result.reports[1]!.session_id } as EvidenceLocator
      const error = await projectSelectedDispatchReportQuotes(taskID, [wrongSession]).catch((error) => error)
      expect(error).toBeInstanceOf(TaskEvidenceSourceError)
      expect(error).toMatchObject({ code: "TASK_EVIDENCE_SOURCE_INVALID" })

      const excerpt = await readEvidence("excerpt", {
        mode: "reads_only", sources: result.deferred_sources,
        evidence_reads: [{ message_id: finals[8]!.message_id, part_id: short.reports[0]!.text_part_ids[0], field: "text" }],
      })
      expect(JSON.parse(excerpt.output).evidence_reads[0].content).toBe(originalTexts[8])
      await Session.updateMessage({ ...reader, finish: "tool-calls", time: { ...reader.time, completed: Date.now() } })
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const expected = [...requestSizes]
      expected[0] = requestSizes[0]! + Math.ceil(full.chars / 2)
      expected[8] = requestSizes[8]! + Math.floor(full.chars / 2) + single + excerpt.chars
      expect(await attribution()).toEqual(expected)
    },
  })
})
