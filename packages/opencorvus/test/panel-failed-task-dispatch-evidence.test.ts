import { expect, spyOn, test } from "bun:test"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { Config } from "@/config/config"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { recordDispatchSettlement } from "@/engine/dispatch-settlement"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { EngineService } from "@/task-api"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import { panelLeafToolID } from "@/panel/action-ids"
import { Instance } from "@/project/instance"
import { ProviderError } from "@/provider/error"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Database } from "@/storage/db"
import { MessageTable, PartTable, ToolPartRequestTable, ToolPartOutcomeTable } from "@/session/session.sql"
import { readAgentMessages, TaskEvidenceSourceError } from "@/tool/read-agent-message"
import { Tool } from "@/tool/tool"
import { PanelLeafTools } from "@/tool/panel"
import { persistEstablishedTask } from "./fixture/engine-task"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { memoryProject } from "./fixture/memory"
import { recordTestSettledWorkerReport } from "./fixture/settled-worker-report"

async function panelLeaf(action: "query_task" | "read_task_dispatch_evidence") {
  const id = panelLeafToolID(action)
  const definition = PanelLeafTools.find((candidate) => candidate.id === id)
  if (!definition) throw new Error(`Missing Panel leaf ${id}`)
  return { id, tool: await definition.init({ agentID: "mission" }) }
}

test("Mission reads a failed child Task's settled worker report and causal Tool result", async () => {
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
        agentID: "base-developer",
      })
      const packageRevision = scheduler.packageRevision
      const mission = await ensureMissionSession({
        missionID: "mission-failed-dispatch-evidence",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const taskID = Identifier.ascending("task")
      const taskRoot = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Source review" })
      const now = Date.now()
      persistEstablishedTask({
        taskID,
        rootSession: taskRoot,
        now,
        title: "Source review",
        request: "Verify whether the source records can be read.",
        productPillar: "work",
        source: "mission",
        metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: project.path,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      await Session.mergeMetadata({
        sessionID: taskRoot.id,
        patch: { configOverlay: { prompt_profile: { active: packageRevision.id } } },
      })
      const worker = await Session.create({ kind: workerCapability.identity.sessionKind, parentID: taskRoot.id, title: "Verifier" })
      const workerInput = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: worker.id,
        role: "user",
        author: "orchestrator",
        time: { created: now + 1 },
        agent: workerCapability.identity.agentID,
        model: { providerID: "test", modelID: "test" },
      })
      const control = await Session.updatePart({
        id: Identifier.ascending("part"), sessionID: worker.id, messageID: workerInput.id,
        type: "text", kind: "user_content", text: "Inspect the original source rows.",
      })
      const assistantBase = {
        sessionID: worker.id,
        parentID: workerInput.id,
        role: "assistant" as const,
        author: workerCapability.identity.agentID,
        agent: workerCapability.identity.agentID,
        providerID: "test",
        modelID: "test",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      }
      const toolMessage = await Session.updateMessage({
        ...assistantBase,
        id: Identifier.ascending("message"),
        time: { created: now + 2 },
      })
      if (toolMessage.role !== "assistant") throw new Error("Expected the worker tool step")
      const toolPart = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: worker.id,
        messageID: toolMessage.id,
        type: "tool",
        callID: "read-source-records",
        tool: "api_fetch",
        state: {
          status: "completed",
          input: { service: "sheets", operation: "spreadsheets.values.get" },
          output: JSON.stringify({ values: [["candidate", "eligible"]] }),
          title: "Source rows",
          metadata: {},
          time: { start: now + 2, end: now + 3 },
        },
      })
      await Session.updateMessage({
        ...toolMessage,
        time: { ...toolMessage.time, completed: now + 3 },
        finish: "tool-calls",
      })
      const workerFinal = await Session.updateMessage({
        ...assistantBase,
        id: "msg_gMfinal",
        time: { created: now + 4 },
      })
      if (workerFinal.role !== "assistant") throw new Error("Expected the final worker report")
      const reportBody = "The sheet contains an eligible candidate; inspect the rows before accepting the failure claim."
      const reportText = reportBody + '\n{"Authorization":"example","column":"eligible"}'
      const safeReport = reportBody + '\n{"Authorization":"<redacted>","column":"eligible"}'
      const reportPart = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: worker.id,
        messageID: workerFinal.id,
        type: "text",
        text: reportText,
      })
      await Session.updateMessage({
        ...workerFinal,
        time: { ...workerFinal.time, completed: now + 5 },
        finish: "stop",
      })
      // Preserved history can share a timestamp. These IDs reverse both
      // sides of the final when sorted as words instead of stored keys.
      const earlier = { message_id: "msg_Zearlier", part_id: Identifier.ascending("part"), text: "Checked source rows." }
      const later = { message_id: "msg_gaLater", part_id: Identifier.ascending("part"), text: "Later follow-up." }
      for (const row of [later, earlier]) {
        const { sessionID, ...assistant } = assistantBase
        const created = workerFinal.time.created
        Database.use(db => db.insert(MessageTable).values({
          id: row.message_id, session_id: sessionID, time_created: created, data: { ...assistant, time: { created } },
        }).run())
        await Session.updatePart({
          id: row.part_id, sessionID, messageID: row.message_id, type: "text", text: row.text,
        })
        await Session.updateMessage({
          ...assistantBase, id: row.message_id, time: { created, completed: created + 1 }, finish: "tool-calls",
        })
      }
      const history = await Session.messages({ sessionID: worker.id })
      expect(history.slice(-3).map(item => item.info.id)).toEqual([earlier.message_id, workerFinal.id, later.message_id])

      const lineage = recordTestDispatchLineage(
        {
          origin: createDispatchLineageOrigin({
            taskID,
            orchestratorSessionID: taskRoot.id,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"),
            toolCallID: Identifier.ascending("call"),
            targetAgentID: workerCapability.identity.agentID,
            projectedWorkerIdentity: workerCapability.identity,
            workScope: { kind: "task" },
            workflowBinding: selectedWorkflowBinding({
              projection: { packageRevision, virtualWorkflows: scheduler.virtualWorkflows },
              workflowID: null,
            }),
            workflowNodeID: null,
            adapterInput: {},
          }),
          childSessionID: worker.id,
          now: now + 6,
        },
        { completeCreatorAssistant: false },
      )
      // The root assistant remains active while its reviewer consumes an exact
      // dispatch-origin boundary. Persist request/outcome timestamps separately.
      const rootMessageID = lineage.payload.orchestrator_message_id
      const boundaryID = Identifier.ascending("part")
      const rootReadID = Identifier.ascending("part")
      const siblingID = Identifier.ascending("part")
      const lateID = Identifier.ascending("part")
      const coincidentID = Identifier.ascending("part")
      const bulkIDs: string[] = []
      Database.use((db) => {
        db.insert(PartTable)
          .values({
            id: boundaryID,
            message_id: rootMessageID,
            time_created: now + 5,
            data: { type: "step-start" },
          })
          .run()
        for (const [id, start, end, output] of [
          [rootReadID, now + 1, now + 3, '{"approved_until":"2026-03-31"}'],
          [siblingID, now + 5, now + 6, "same-step sibling"],
          [lateID, now + 2, now + 8, "late completion"],
          [coincidentID, now + 2, now + 5, "unorderable same-millisecond outcome"],
        ] as const) {
          db.insert(ToolPartRequestTable)
            .values({
              id,
              message_id: rootMessageID,
              time_created: start,
              data: {
                type: "tool-request",
                tool: "read",
                callID: `call-${id}`,
                input: { source: "approval" + "界".repeat(25), Authorization: "example" },
                time: { start },
              },
            })
            .run()
          db.insert(ToolPartOutcomeTable)
            .values({
              id: Identifier.ascending("part"),
              request_part_id: id,
              time_created: end,
              data: { outcome: "completed", title: "Source", output, metadata: {}, time: { end } },
            })
            .run()
        }
      })
      const fillTo = (count: number) => Database.immediateTransaction((db) => {
        for (let slot = bulkIDs.length; slot < count; slot++) {
          const id = Identifier.ascending("part")
          bulkIDs.push(id)
          db.insert(ToolPartRequestTable).values({ id, message_id: rootMessageID, time_created: now + 1,
            data: { type: "tool-request", tool: "read", callID: `bulk-${slot}`, input: { slot }, time: { start: now + 1 } },
          }).run()
          db.insert(ToolPartOutcomeTable).values({ id: Identifier.ascending("part"), request_part_id: id, time_created: now + 3,
            data: { outcome: "completed", title: "Source", output: JSON.stringify({ slot }), metadata: {}, time: { end: now + 3 } },
          }).run()
        }
      })
      const originSource = { kind: "dispatch_origin" as const, dispatch_id: lineage.dispatchID }
      const originInput = { sources: [originSource] }
      // The approval and 142 slots fill the compact index exactly, including escaped JSON.
      fillTo(142)
      const readWithSlots = async () => {
        using previews = spyOn(ProviderError, "redactSensitiveProviderValue")
        const evidence = JSON.parse(await readAgentMessages(taskID, originInput))
        const slots = previews.mock.calls.flatMap(([input]) =>
          input && typeof input === "object" && "slot" in input ? [input.slot] : [],
        )
        return { evidence, slots }
      }
      const { evidence: originEvidence, slots: completeSlots } = await readWithSlots()
      expect(JSON.stringify(originEvidence.causal_part_reference_index.refs).length).toBe(40_000)
      expect(JSON.parse(originEvidence.causal_part_reference_index.refs[0].input_preview))
        .toEqual({ source: "approval" + "界".repeat(25), Authorization: "<redacted>" })
      expect(originEvidence.messages).toEqual([])
      expect(originEvidence.origins).toEqual([
        {
          source: originSource,
          session_id: taskRoot.id,
          message_id: rootMessageID,
          execution_epoch: lineage.payload.execution_epoch,
          before_provider_step: { part_id: boundaryID, time_created: now + 5 },
        },
      ])
      expect(new Set(originEvidence.causal_part_reference_index.refs.map((ref: { part_id: string }) => ref.part_id))).toEqual(new Set([rootReadID, ...bulkIDs]))
      const visitedParts: string[] = []
      let page = originEvidence
      for (;;) {
        const parts = page.causal_part_message_inventory.flatMap((message: { part_facts: Array<{ part_id: string }> }) => message.part_facts.map((part) => part.part_id))
        expect(parts.length).toBeLessThanOrEqual(16)
        visitedParts.push(...parts)
        if (page.inventory_next_before.length === 0) break
        page = JSON.parse(await readAgentMessages(taskID, { ...originInput, inventory_before: page.inventory_next_before }))
      }
      expect(new Set(visitedParts)).toEqual(new Set([rootReadID, ...bulkIDs]))
      fillTo(398)
      const [selectedRoot] = await MessageStore.byIDs({
        sessionID: taskRoot.id, messageIDs: [rootMessageID],
        partIDs: [...Array.from({ length: 250_001 }, (_, i) => `prt_other_${i}`), rootReadID, boundaryID],
      })
      expect(selectedRoot!.parts.map(part => part.id)).toEqual([rootReadID, boundaryID])
      {
        using batches = spyOn(MessageStore, "matching")
        const digest = JSON.parse(await readAgentMessages(taskID, { ...originInput, mode: "digest" }))
        const single = JSON.parse(await readAgentMessages(taskID, {
          ...originInput, mode: "digest",
          evidence_reads: [{ message_id: rootMessageID, part_id: rootReadID, field: "output" }],
        }))
        expect(digest).toEqual({ mode: "digest", digests: [], origins: originEvidence.origins, evidence_reads: [] })
        expect(single.evidence_reads[0].content).toBe('{"approved_until":"2026-03-31"}')
        const hydrated = batches.mock.results.map(result => {
          if (result.type !== "return") throw result.value
          return result.value.flatMap(row => row.parts.map(part => part.id))
        })
        expect(hydrated.map(parts => parts.length)).toEqual([0, 1])
        expect(hydrated[1]).toEqual([rootReadID])
        await readAgentMessages(taskID, originInput)
        const fullBatch = batches.mock.results.at(-1)!
        if (fullBatch.type !== "return") throw fullBatch.value
        expect(new Set(fullBatch.value.flatMap(row => row.parts.map(part => part.id))))
          .toEqual(new Set([rootReadID, ...bulkIDs]))
      }
      const { evidence: large, slots: largeSlots } = await readWithSlots()
      expect(large.causal_part_reference_index).toEqual({ complete: false, part_count: 399, refs: [] })
      expect(large.causal_part_message_inventory[0].part_facts.map((part: { part_id: string }) => part.part_id))
        .toEqual(bulkIDs.slice(-16))
      expect(completeSlots).toEqual(Array.from({ length: 142 }, (_, i) => i))
      expect(largeSlots).toEqual([
        ...Array.from({ length: 143 }, (_, i) => i),
        ...Array.from({ length: 16 }, (_, i) => i + 382),
      ])
      await expect(readAgentMessages(taskID, {
        ...originInput,
        inventory_before: [{ source: originSource, before_message_id: rootMessageID, before_part_id: siblingID }],
      })).rejects.toMatchObject({
        code: "TASK_EVIDENCE_SOURCE_INVALID", message: "Inventory cursor is not a causal Part of the selected source",
      })
      const readOrigin = JSON.parse(
        await readAgentMessages(taskID, {
          ...originInput,
          evidence_reads: [{ message_id: rootMessageID, part_id: rootReadID, field: "output" }],
        }),
      )
      expect(readOrigin.evidence_reads[0].content).toBe('{"approved_until":"2026-03-31"}')
      for (const mode of ["full", "reads_only"]) {
        for (const part_id of [siblingID, lateID, coincidentID]) {
          await expect(
            readAgentMessages(taskID, {
              ...originInput, mode,
              evidence_reads: [{ message_id: rootMessageID, part_id, field: "output" }],
            }),
          ).rejects.toBeInstanceOf(TaskEvidenceSourceError)
        }
      }
      await expect(readAgentMessages(Identifier.ascending("task"), originInput)).rejects.toMatchObject({
        code: "TASK_EVIDENCE_SOURCE_INVALID",
      })
      await recordTestSettledWorkerReport({
        taskID, rootSessionID: taskRoot.id, worker, capability: workerCapability,
        inputMessageID: workerInput.id, controlPartID: control.id, finalMessageID: workerFinal.id, dispatchID: lineage.dispatchID,
        workflowBinding: lineage.payload.workflow_binding, request: "Inspect the original source rows.",
      })
      recordDispatchSettlement({
        taskID,
        dispatchID: lineage.dispatchID,
        outcome: DispatchOutcome.terminal({ sessionID: worker.id, finalMessageID: workerFinal.id }),
        now: now + 6,
      })
      await EngineService.cancelTask(taskID, {
        origin: {
          actor: "user",
          source: "task.cancel",
          requestID: `${taskID}:stop`,
          surface: "api",
          reason: "Source unavailable",
        },
      })
      const observationAnchor = currentTaskObservationAnchor(taskID)
      const missionInput = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: mission.id,
        role: "user",
        author: "orchestrator",
        time: { created: now + 8 },
        agent: "mission",
        model: { providerID: "test", modelID: "test" },
      })
      let caller = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: mission.id,
        parentID: missionInput.id,
        role: "assistant",
        author: "mission",
        time: { created: now + 9 },
        agent: "mission",
        providerID: "test",
        modelID: "test",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      })
      const query = await panelLeaf("query_task")
      const read = await panelLeaf("read_task_dispatch_evidence")
      const context = (toolID: string, callID: string) => ({
        sessionID: mission.id,
        messageID: caller.id,
        callID,
        agent: "mission",
        abort: new AbortController().signal,
        messages: [],
        executionSurface: Tool.executionSurface([toolID], []),
        extra: { surface: "panel" },
        metadata() {},
        async ask() {},
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: mission.id,
        messageID: caller.id,
        type: "step-start",
      })
      const queryCallID = "query-failed-child"
      const queryPart = await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: mission.id,
        messageID: caller.id,
        type: "tool",
        callID: queryCallID,
        tool: query.id,
        state: { status: "running", input: { taskIDs: [taskID] }, time: { start: now + 10 } },
      })
      if (queryPart.type !== "tool") throw new Error("Expected the Mission query tool request")
      const queried = await query.tool.execute({ taskIDs: [taskID] }, context(query.id, queryCallID))
      expect(JSON.parse(queried.output).tasks[0]).toMatchObject({
        taskID,
        status: "inactive",
        task_observation: observationAnchor,
      })
      await Session.updatePart({
        ...queryPart,
        state: {
          status: "completed",
          input: { taskIDs: [taskID] },
          output: queried.output,
          title: queried.title,
          metadata: queried.metadata,
          time: { start: now + 10, end: now + 11 },
        },
      })
      if (caller.role !== "assistant" || missionInput.role !== "user") throw new Error("Expected the Mission query step")
      await Session.updateMessage({ ...caller, finish: "tool-calls", time: { ...caller.time, completed: now + 11 } })
      const { orderKey: inputKey, ...originalInput } = missionInput
      const correction = await Session.updateMessage({
        ...originalInput, id: Identifier.ascending("message"), deliveryLane: "next_step", time: { created: now + 12 },
      })
      const { orderKey: stepKey, ...step } = caller
      caller = await Session.beginAssistantReply({
        ...step, id: Identifier.ascending("message"), time: { created: now + 13 }, parentID: correction.id,
        acceptedInputMessageIDs: [missionInput.id, correction.id],
      })
      expect(caller).toMatchObject({ parentID: correction.id, acceptedInputMessageIDs: [missionInput.id, correction.id] })
      const executeRead = async (input: Record<string, unknown>, callID: string) => {
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "step-start",
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: mission.id,
          messageID: caller.id,
          type: "tool",
          callID,
          tool: read.id,
          state: { status: "running", input, time: { start: now + 12 } },
        })
        return JSON.parse((await read.tool.execute(input, context(read.id, callID))).output)
      }
      const selected = { taskID, sources: [{ kind: "dispatch_result" as const, message_id: workerFinal.id }] }
      const mixedPage = JSON.parse(await readAgentMessages(taskID, {
        sources: [originSource, ...selected.sources],
        evidence_reads: [{ message_id: earlier.message_id, part_id: earlier.part_id, field: "text" }],
      }))
      expect(mixedPage.causal_part_reference_index).toEqual({ complete: false, part_count: 402, refs: [] })
      expect(mixedPage.causal_part_message_inventory.map((message: { message_id: string }) => message.message_id))
        .toEqual([rootMessageID, toolMessage.id, earlier.message_id, workerFinal.id])
      expect(mixedPage.evidence_reads[0].content).toBe(earlier.text)
      const inventory = await executeRead(selected, "read-failed-worker-inventory")
      expect(inventory).toMatchObject({
        taskID,
        task_observation: observationAnchor,
        messages: [{ message_id: workerFinal.id }],
        causal_part_message_inventory: [
          { message_id: toolMessage.id },
          { message_id: earlier.message_id, part_facts: [{ part_id: earlier.part_id, text_preview: earlier.text }] },
          { message_id: workerFinal.id },
        ],
      })
      const readText = (row: typeof earlier) => executeRead({
        ...selected, mode: "reads_only",
        evidence_reads: [{ message_id: row.message_id, part_id: row.part_id, field: "text" }],
      }, `read-${row.message_id}`)
      expect((await readText(earlier)).evidence_reads[0].content).toBe(earlier.text)
      await expect(readText(later)).rejects.toMatchObject({
        code: "TASK_EVIDENCE_SOURCE_INVALID",
        message: `Evidence Part ${later.part_id} of Message ${later.message_id} is not causal to the selected sources`,
      })
      const digest = await executeRead({ ...selected, mode: "digest" }, "read-failed-worker-digest")
      const reportRead = await executeRead({
        ...selected, mode: "reads_only",
        evidence_reads: [{ message_id: workerFinal.id, part_id: reportPart.id, field: "text" }],
      }, "read-failed-worker-report")
      const original = await MessageStore.get({ sessionID: worker.id, messageID: workerFinal.id })
      expect(original.parts).toMatchObject([{ id: reportPart.id, text: reportText }])
      expect(reportRead.evidence_reads[0]).toMatchObject({
        redacted: true, content: safeReport, total_chars: safeReport.length, next_offset: null,
      })
      expect(inventory.messages[0].text).toEqual([safeReport])
      using batchRead = spyOn(MessageStore, "matching")
      const evidence = await executeRead(
        {
          ...selected,
          mode: "reads_only",
          evidence_reads: [
            { message_id: toolMessage.id, part_id: toolPart.id, field: "output" },
            { message_id: toolMessage.id, part_id: toolPart.id, field: "input" },
          ],
        },
        "read-failed-worker-tool-result",
      )
      expect([digest.mode, evidence.mode]).toEqual(["digest", "reads_only"])
      expect(digest).toMatchObject({
        taskID, task_observation: observationAnchor,
        digests: [{
          message_id: workerFinal.id, session_id: worker.id,
          text_digest: { text: safeReport, total_chars: safeReport.length, truncated: false },
          tool_summary: { total_calls: 1, completed_calls: 1 },
        }],
      })
      expect(evidence).toMatchObject({
        taskID, task_observation: observationAnchor,
        evidence_reads: [
          { message_id: toolMessage.id, part_id: toolPart.id, field: "output", next_offset: null },
          { message_id: toolMessage.id, part_id: toolPart.id, field: "input", next_offset: null },
        ],
      })
      expect(JSON.parse(evidence.evidence_reads[0].content)).toEqual({ values: [["candidate", "eligible"]] })
      expect(JSON.parse(evidence.evidence_reads[1].content)).toEqual({ service: "sheets", operation: "spreadsheets.values.get" })
      const mixed = JSON.parse(await readAgentMessages(taskID, {
        sources: [originSource, ...selected.sources], mode: "reads_only",
        evidence_reads: [
          { message_id: earlier.message_id, part_id: earlier.part_id, field: "text" },
          { message_id: rootMessageID, part_id: rootReadID, field: "output" },
        ],
      }))
      expect(mixed.origins).toEqual(originEvidence.origins)
      expect(mixed.evidence_reads.map((read: { content: string }) => read.content))
        .toEqual([earlier.text, readOrigin.evidence_reads[0].content])
      const batches: [string, string[]][][] = []
      for (const [index, [input]] of batchRead.mock.calls.entries()) {
        if (input.sessionID !== worker.id && input.sessionID !== taskRoot.id) continue
        const result = batchRead.mock.results[index]!
        if (result.type !== "return") throw new Error("Expected a stored evidence batch")
        const rows = result.value
        batches.push(rows.map((row): [string, string[]] => [row.info.id, row.parts.map(part => part.id)]))
      }
      expect(batches).toEqual([
        [[toolMessage.id, [toolPart.id]], [workerFinal.id, []]],
        [[rootMessageID, [rootReadID]]],
        [[earlier.message_id, [earlier.part_id]], [workerFinal.id, []]],
      ])

      const otherMission = await ensureMissionSession({
        missionID: "unrelated-mission-failed-dispatch-evidence",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const otherInput = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: otherMission.id,
        role: "user",
        author: "orchestrator",
        time: { created: now + 13 },
        agent: "mission",
        model: { providerID: "test", modelID: "test" },
      })
      const otherCaller = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: otherMission.id,
        parentID: otherInput.id,
        role: "assistant",
        author: "mission",
        time: { created: now + 14 },
        agent: "mission",
        providerID: "test",
        modelID: "test",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      })
      const otherCallID = "other-mission-read-failed-worker"
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: otherMission.id,
        messageID: otherCaller.id,
        type: "tool",
        callID: otherCallID,
        tool: read.id,
        state: {
          status: "running",
          input: { taskID, sources: [{ kind: "dispatch_result" as const, message_id: workerFinal.id }] },
          time: { start: now + 15 },
        },
      })
      await expect(
        read.tool.execute(
          { taskID, sources: [{ kind: "dispatch_result" as const, message_id: workerFinal.id }] },
          {
            ...context(read.id, otherCallID),
            sessionID: otherMission.id,
            messageID: otherCaller.id,
          },
        ),
      ).rejects.toThrow(`Cross-Task Artifact source ${taskID} is outside Mission ${otherMission.missionID} lineage`)

      Database.immediateTransaction((db) => {
        acceptTaskRootIngressInTransaction(db, {
          taskID,
          executionEpoch: 1,
          source: "inline",
          sourceID: "fresh-source-read",
          inlinePayload: { note: "Resume the child Task for a fresh source read" },
          semanticTurnLimit: 3,
          activationLimit: 4,
          now: now + 16,
        })
      })
      await EngineService.cancelTask(taskID, {
        origin: {
          actor: "user",
          source: "task.cancel",
          requestID: `${taskID}:stop-2`,
          surface: "api",
          reason: "Fresh occurrence settled",
        },
      })
      await expect(
        executeRead(
          { taskID, sources: [{ kind: "dispatch_result" as const, message_id: workerFinal.id }] },
          "read-stale-failed-occurrence",
        ),
      ).rejects.toThrow(`panel.read_task_dispatch_evidence observed state changed for Task ${taskID}`)
    },
  })
})
