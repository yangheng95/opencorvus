import { afterEach, expect, spyOn, test } from "bun:test"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { createAgentCoordinationRequest, createAgentCoordinationResponse } from "@/engine/agent-coordination"
import { describeTask } from "@/engine/describe"
import { createDispatchLineageOrigin } from "@/engine/dispatch-lineage"
import { recordDispatchSettlement } from "@/engine/dispatch-settlement"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { selectedWorkflowBinding } from "@/engine/workflow-binding"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { FactCheckAgent, loadTargetMessageText } from "@/fact-check"
import * as AgentRunner from "@/agent/runner"
import { controlTextSHA256 } from "@/orchestrator/dispatch-turn-projection"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { PartTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { publishSessionStatus, publishSettledSessionTerminalStatus } from "@/session/status-publication"
import { SessionStatus } from "@/session/status"
import { withHandoffDrainToolResultControl } from "@/session/tool-result-control"
import {
  readAgentMessages,
  projectSelectedDispatchReportQuotes,
  TaskEvidenceSourceError,
} from "@/tool/read-agent-message"
import { persistEstablishedTask } from "./fixture/engine-task"
import { recordTestDispatchLineage } from "./fixture/dispatch-lineage"
import { copyFixtureGit } from "./fixture/fixture"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

// Real backend data primitives; no Provider, SDK model, native worker or UI qualification.
for (const mode of ["coordinated", "completed", "corrected", "error", "aborted", "pending", "no_final"] as const) {
  const reason = mode === "pending" || mode === "no_final" || mode === "corrected" ? "completed" : mode
  test(`qualifies actual ${mode} worker occurrence evidence`, async () => {
    await using project = await memoryDirectory()
    await using foreignProject = mode === "coordinated" ? await memoryDirectory() : null
    // Native Task binding reads the actual Git tree. Identity belongs to each directory.
    await copyFixtureGit(project.path, "committed")
    if (foreignProject) await copyFixtureGit(foreignProject.path, "committed")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
          prompt_profile: { active: "base" },
        })
        const { workerCapability: cap } = await PromptProfileResolver.resolveWorkerTurnProjection({
          projectDirectory: project.path,
          config,
          agentID: "base-researcher",
        })
        const taskID = Identifier.ascending("task"),
          now = Date.now(),
          request = "Read the assigned public sources independently."
        const root = Session.prepareRootNext({
          kind: "root",
          directory: project.path,
          title: "Worker final authority",
          metadata: { taskConfigSnapshot: config },
        })
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: root.title,
          request,
          productPillar: "work",
          source: "test",
          metadata: { actor: "user" },
          projectID: Instance.project.id,
          packageRevision: cap.packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: cap.packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const worker = await Session.create({
          kind: cap.identity.sessionKind,
          parentID: root.id,
          title: cap.identity.agentID,
        })
        expect(worker.projectID).toBe(Project.directoryProjectID(project.path))
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: worker.id,
          role: "user",
          author: "orchestrator",
          agent: cap.identity.agentID,
          model: { providerID: "fixture", modelID: "metadata-only" },
          time: { created: Date.now() },
        })
        if (input.role !== "user") throw new Error("Expected the dispatch input")
        const control = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: worker.id,
          messageID: input.id,
          type: "text",
          kind: "user_content",
          text: request,
        })
        if (control.type !== "text") throw new Error("Expected actual control TextPart")
        const dispatchID = Identifier.ascending("artifact")
        const workflow = selectedWorkflowBinding({
          projection: { packageRevision: cap.packageRevision, virtualWorkflows: {} },
          workflowID: null,
        })
        const lineage = recordTestDispatchLineage({
          origin: createDispatchLineageOrigin({
            dispatchID,
            taskID,
            orchestratorSessionID: root.id,
            orchestratorMessageID: Identifier.ascending("message"),
            toolPartID: Identifier.ascending("part"),
            toolCallID: "call_dispatch_baseline",
            targetAgentID: cap.identity.agentID,
            projectedWorkerIdentity: cap.identity,
            workScope: { kind: "task" },
            workflowBinding: workflow,
            workflowNodeID: null,
            adapterInput: { question: request },
          }),
          childSessionID: worker.id,
        })
        const descriptor = WorkerTurnDescriptor.create({
          sessionID: worker.id,
          payload: {
            identity: cap.identity,
            expertSquadID: cap.expertSquadID,
            packageRevision: cap.packageRevision,
            model: { selection: "explicit", providerID: "fixture", modelID: "metadata-only" },
            prompt: { systemMode: "complete", systemSha256: controlTextSHA256("Worker final backend fixture") },
            tools: {
              enabled: cap.builtInToolIDs,
              stageOwned: [],
              stageMaterializers: {},
              coordinationHandoff: "request_orchestrator_decision",
            },
            output: { format: "text", resultMode: "reply" },
            lifecycle: { taskID, workScope: { kind: "task" } },
            messageAuthority: {
              user_message_id: input.id,
              control_text_parts: [{ part_id: control.id, text_sha256: controlTextSHA256(control.text) }],
            },
            dispatchTurn: {
              kind: "initial",
              current_dispatch_id: dispatchID,
              workflow_binding: workflow,
              workflow_node_id: null,
              workflow_occurrence_id: dispatchID,
              delivery_slice_revision_ids: [],
              evidence_locators: [],
              task_authority: {
                task_id: taskID,
                root_session_id: root.id,
                request_sha256: controlTextSHA256(request),
                initial_control_text_parts: [],
              },
            },
          },
        })
        if (mode === "completed" || mode === "corrected") {
          await Session.updateMessage({ ...input, extra: { workerTurnDescriptor: { id: descriptor.id, hash: descriptor.hash } } })
        }
        const narration = async (body: string, parentID = input.id, agent = cap.identity.agentID) => {
          const message = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID: worker.id, parentID,
            role: "assistant", author: agent, agent,
            providerID: "fixture", modelID: "metadata-only",
            time: { created: Date.now() },
            path: { cwd: project.path, root: project.path }, cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          if (message.role !== "assistant") throw new Error("Expected narration assistant Message")
          const part = await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: worker.id, messageID: message.id, type: "text", text: body,
          })
          return { message, part }
        }
        const reference = "前段分析。".padEnd(159, "甲")
        const preview = (reference + "🪶").padEnd(239, "乙")
        const page = (preview + "🪶").padEnd(7999, "文")
        const earlierBody = page + "🪶完整结尾。"
        const earlier = await narration(earlierBody)
        const earlierTool = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: worker.id, messageID: earlier.message.id,
          type: "tool", tool: "read", callID: "call_earlier_narration",
          state: { status: "completed", input: { filePath: "source-review.md" }, output: "Captured source evidence.",
            title: "Read source", metadata: {}, time: { start: Date.now() - 1, end: Date.now() } },
        })
        const reasoning = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: worker.id, messageID: earlier.message.id,
          type: "reasoning", text: "Synthetic reasoning placeholder", time: { start: Date.now(), end: Date.now() },
        })
        const textOnly = await narration("Visible narration between provider steps.")
        const { orderKey: otherInputOrderKey, ...otherInputFields } = input
        const differentInput = await Session.updateMessage({
          ...otherInputFields, id: Identifier.ascending("message"), time: { created: Date.now() },
        })
        const otherInput = await narration("Another input occurrence.", differentInput.id)
        const compactor = await narration("Compactor context.", input.id, "compaction")
        const otherActor = await narration("Independent file review.", input.id, "base-developer")
        const otherTool = await Session.updatePart({
          id: Identifier.ascending("part"), sessionID: worker.id, messageID: otherActor.message.id,
          type: "tool", tool: "read", callID: "call_peer_read",
          state: { status: "completed", input: { filePath: "implementation.md" }, output: "Separate review.",
            title: "Read implementation", metadata: {}, time: { start: Date.now() - 1, end: Date.now() } },
        })
        for (const item of [earlier, textOnly, otherInput, compactor, otherActor]) {
          await Session.updateMessage({
            ...item.message, time: { ...item.message.time, completed: Date.now() }, finish: "tool-calls",
          })
        }
        const correction = mode === "corrected"
          ? await Session.updateMessage({
              ...otherInputFields, id: Identifier.ascending("message"), time: { created: Date.now() },
            })
          : undefined
        if (correction) {
          await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: worker.id, messageID: correction.id,
            type: "text", text: "Include the source reviewed in the first step.",
          })
        }
        const final = await Session.beginAssistantReply({
          id: Identifier.ascending("message"),
          sessionID: worker.id,
          parentID: correction?.id ?? input.id,
          acceptedInputMessageIDs: correction ? [input.id, correction.id] : [input.id],
          role: "assistant",
          author: cap.identity.agentID,
          agent: cap.identity.agentID,
          providerID: "fixture",
          modelID: "metadata-only",
          time: { created: Date.now() },
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (final.role !== "assistant") throw new Error("Expected actual assistant final Message")
        const body = "The sources are readable; confirm the assigned research boundary before continuing."
        const text = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: worker.id,
          messageID: final.id,
          type: "text",
          text: body,
        })
        let toolFacts: { part_id: string; call_id: string; tool_name: string; status: string }[] = []
        const partIDs = [text.id]
        const reportText = [body]
        const headers = '{"headers":{"state":"sample","size":"small"}}'
        if (mode === "completed") {
          const metadata = await Session.updatePart({
            id: Identifier.ascending("part"), sessionID: worker.id, messageID: final.id, type: "text", text: headers,
          })
          partIDs.push(metadata.id)
          reportText.push('{"headers":{"state":"<redacted>","size":"small"}}')
        }
        const quoted = reportText.join("\n\n")
        let coordinationRequestID: string | undefined
        if (reason === "coordinated") {
          const toolInput = {
            summary: "Confirm the assigned boundary",
            details: body,
            blocking: true,
            requested_decision: "Confirm the exact research boundary",
            severity: "blocked" as const,
          }
          const callID = "call_coordinate_baseline"
          const part = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: worker.id,
            messageID: final.id,
            type: "tool",
            tool: "request_orchestrator_decision",
            callID,
            state: { status: "running", input: toolInput, time: { start: Date.now() } },
          })
          if (part.type !== "tool" || part.state.status !== "running")
            throw new Error("Expected actual running coordination Tool")
          const coordination = await createAgentCoordinationRequest({
            taskID,
            sessionID: worker.id,
            agent: cap.identity.agentID,
            workerBinding: {
              identity: cap.identity,
              expertSquadID: cap.expertSquadID,
              workerTurnDescriptorID: descriptor.id,
              workerTurnDescriptorHash: descriptor.hash,
            },
            messageID: final.id,
            callID,
            summary: toolInput.summary,
            details: body,
            blocking: true,
            requestedDecision: toolInput.requested_decision,
            toolInput,
            severity: "blocked",
          })
          const output = JSON.stringify({ requestID: coordination.payload.request_id, summary: toolInput.summary })
          await Session.updatePart({
            ...part,
            state: {
              status: "completed",
              input: toolInput,
              output,
              title: "Coordination recorded",
              metadata: withHandoffDrainToolResultControl(
                {},
                { requestID: coordination.payload.request_id, dispatchLineageID: lineage.artifactID },
              ),
              time: { start: part.state.time.start, end: Date.now() },
            },
          })
          coordinationRequestID = coordination.payload.request_id
          partIDs.push(part.id)
          toolFacts.push({
            part_id: part.id,
            call_id: callID,
            tool_name: "request_orchestrator_decision",
            status: "completed",
          })
        }
        await Session.updateMessage({
          ...final,
          finish: reason === "coordinated" ? "tool-calls" : "stop",
          time: { ...final.time, completed: Date.now() },
        })
        const status =
          mode === "pending"
            ? await (async () => {
                await publishSessionStatus(worker, { type: "streaming" }, { taskID, inputMessageID: input.id })
                return SessionStatus.getExecution(worker.id, input.id)
              })()
            : await publishSettledSessionTerminalStatus({
                session: worker,
                taskID,
                inputMessageID: input.id,
                status: {
                  type: "terminal",
                  reason,
                  ...(mode === "no_final" ? {} : { final_message_id: final.id }),
                  ...(reason === "error" ? { error: "Fixture worker operation failed after its visible report" } : {}),
                },
              })
        if (coordinationRequestID) {
          const settlement = recordDispatchSettlement({
            taskID,
            dispatchID,
            outcome: DispatchOutcome.coordination({
              sessionID: worker.id,
              requestID: coordinationRequestID,
              dispatchLineageID: lineage.artifactID,
            }),
          })
          expect(settlement.payload).toMatchObject({
            task_id: taskID, dispatch_id: dispatchID, session_id: worker.id, dispatch_lineage_id: lineage.artifactID,
          })
        }
        const full = await MessageStore.get({ sessionID: worker.id, messageID: final.id })
        if (correction) expect(full.info).toMatchObject({
          parentID: correction.id, acceptedInputMessageIDs: [input.id, correction.id],
        })
        const event = ProtocolStore.latestSessionOccurrenceEvent(worker.id, "agent.execution.lifecycle", input.id)
        expect(event).toMatchObject({ taskID, sessionID: worker.id, payload: { inputMessageID: input.id, status } })
        const sources = [{ kind: "dispatch_result", message_id: final.id }]
        const report = readAgentMessages(taskID, { sources })
        if (mode === "pending" || mode === "no_final") {
          await expect(report).rejects.toBeInstanceOf(TaskEvidenceSourceError)
          await expect(report).rejects.toMatchObject({
            code: "TASK_EVIDENCE_SOURCE_INVALID",
            message: `Message ${final.id} is not a physically settled worker final for Task ${taskID}`,
          })
          expect(status).toMatchObject(
            mode === "pending" ? { type: "streaming" } : { type: "terminal", reason: "completed" },
          )
          return
        }
        expect(status).toMatchObject({ type: "terminal", reason, final_message_id: final.id })
        expect(full.parts.map((item) => item.id)).toEqual(partIDs)
        const read = JSON.parse(await report)
        expect(read.messages).toMatchObject([{
          message_id: final.id,
          session_id: worker.id,
          author: cap.identity.agentID,
          text: reportText,
          ...(mode === "coordinated" ? { tool_facts: toolFacts } : {}),
        }])
        const quotes = await projectSelectedDispatchReportQuotes(taskID, [
          { source: "session_message", session_id: worker.id, message_id: final.id },
        ])
        if (mode === "completed" || mode === "corrected") {
          const target = await Session.snapshotAssistantMessage({ sessionID: worker.id, messageID: final.id })
          const description = await describeTask(taskID)
          const reference = description.agent_message_refs?.find(entry => entry.message_id === final.id)
          expect({ target, reference }).toMatchObject({
            target: {
              finished: true, messageID: final.id, agentID: cap.identity.agentID,
              workerTurnDescriptor: { id: descriptor.id, hash: descriptor.hash },
            },
            reference: { parent_message_id: correction?.id ?? input.id, worker_turn_descriptor_id: descriptor.id },
          })
          const earlierTarget = await Session.snapshotAssistantMessage({ sessionID: worker.id, messageID: earlier.message.id })
          if (!target.finished || !earlierTarget.finished) throw new Error("Expected two completed worker snapshots")
          using reads = spyOn(MessageStore, "byIDs")
          if (mode === "completed") expect(full.parts[1]).toMatchObject({ type: "text", text: headers })
          const review = await loadTargetMessageText(worker.id, final.id, target.contentHash)
          expect({ review, quote: quotes?.reports[0]?.text.content }).toEqual({ review: quoted, quote: quoted })
          expect(reads.mock.calls).toEqual([[{ sessionID: worker.id, messageIDs: [final.id] }]])
          expect(await loadTargetMessageText(worker.id, earlier.message.id, earlierTarget.contentHash)).toBe(earlierBody)
          await expect(loadTargetMessageText(worker.id, input.id, target.contentHash)).rejects.toThrow(
            `fact-check: target message ${input.id} is not a completed assistant message`,
          )
          await expect(loadTargetMessageText(root.id, final.id, target.contentHash)).rejects.toThrow(
            `fact-check: target message ${final.id} not found in session ${root.id}`,
          )
          await expect(loadTargetMessageText(worker.id, final.id, earlierTarget.contentHash)).rejects.toThrow(
            `fact-check: target message ${final.id} content hash changed`,
          )
          const prompts: string[] = []
          const stop = new Error("Stop at the agent runner boundary")
          using runner = spyOn(AgentRunner, "runAgentSession").mockImplementation(async run => {
            prompts.push(await run.buildUserPrompt(new Set()))
            throw stop
          })
          for (const snapshot of [earlierTarget, target]) {
            await expect(FactCheckAgent.run({
              taskID, orchestratorSessionID: root.id, agentID: "research-studio-fact-checker",
              workScope: { kind: "task" }, packageRevision: cap.packageRevision,
              reason: "Verify the worker's source evidence.",
              targetSessionID: worker.id, targetAgent: snapshot.agentID, targetMessageID: snapshot.messageID,
              targetMessageContentHash: snapshot.contentHash,
            })).rejects.toBe(stop)
          }
          const excerpts = prompts.map(prompt => prompt.split("# Target message content\n\n```\n")[1]?.split("\n```\n")[0])
          expect(excerpts).toEqual([page + "\n\n…(truncated; 7 UTF-16 code units remaining)", quoted])
          for (const prompt of prompts) expect(prompt).toContain(`Search Task ${taskID}'s Artifact catalog`)
        }
        expect(quotes?.reports).toMatchObject([{
          message_id: final.id, session_id: worker.id,
          text: { content: quoted, total_chars: quoted.length, redacted: mode === "completed" },
        }])
        async function checkPeerRead() {
          const peerRead = { message_id: otherActor.message.id, part_id: otherTool.id, field: "output" }
          await expect(readAgentMessages(taskID, { sources, mode: "reads_only", evidence_reads: [peerRead] }))
            .rejects.toMatchObject({
              code: "TASK_EVIDENCE_SOURCE_INVALID",
              message: `Evidence Part ${otherTool.id} of Message ${otherActor.message.id} is not causal to the selected sources`,
            })
        }
        if (mode === "completed") {
          const stored = await MessageStore.get({ sessionID: worker.id, messageID: otherActor.message.id })
          expect(stored).toMatchObject({
            info: { parentID: input.id, agent: "base-developer" },
            parts: [{ id: otherActor.part.id }, { id: otherTool.id, state: { output: "Separate review." } }],
          })
          const digest = JSON.parse(await readAgentMessages(taskID, { sources, mode: "digest" }))
          expect(digest.digests[0].tool_summary).toMatchObject({ total_calls: 1, completed_calls: 1, tools_used: ["read"] })
          await checkPeerRead()
        }
        expect(read.causal_part_reference_index.refs.map((part: { part_id: string }) => part.part_id)).toEqual([
          earlier.part.id, earlierTool.id, textOnly.part.id, ...partIDs,
        ])
        const firstText = JSON.parse(await readAgentMessages(taskID, { sources, evidence_reads: [{
          message_id: earlier.message.id, part_id: earlier.part.id, field: "text", limit: 8000,
        }] })).evidence_reads[0]
        expect(firstText).toMatchObject({
          part_type: "text", field: "text", source: "message-part-text",
          total_chars: earlierBody.length, offset: 0, end: page.length, next_offset: page.length,
          content: page,
        })
        expect(read.causal_part_reference_index.refs[0]).toMatchObject({
          part_id: earlier.part.id, text_preview: reference, text_preview_truncated: true,
        })
        expect(read.causal_part_message_inventory[0].part_facts[0]).toMatchObject({
          part_id: earlier.part.id, text_preview: preview, text_preview_truncated: true,
        })
        const remaining = JSON.parse(await readAgentMessages(taskID, { sources, mode: "reads_only", evidence_reads: [
          { message_id: earlier.message.id, part_id: earlier.part.id, field: "text", offset: firstText.next_offset },
          { message_id: earlier.message.id, part_id: earlierTool.id, field: "output", limit: 100 },
        ] })).evidence_reads
        expect(remaining[0]).toMatchObject({ content: "🪶完整结尾。", offset: page.length, end: earlierBody.length })
        expect({ text: firstText.content + remaining[0].content, next: remaining[0].next_offset, tool: remaining[1].content })
          .toEqual({ text: earlierBody, next: null, tool: "Captured source evidence." })
        for (const target of [
          { message_id: otherInput.message.id, part_id: otherInput.part.id },
          { message_id: earlier.message.id, part_id: reasoning.id },
        ]) {
          await expect(readAgentMessages(taskID, { sources, evidence_reads: [{ ...target, field: "text" }] }))
            .rejects.toMatchObject({
              name: "TaskEvidenceSourceError", code: "TASK_EVIDENCE_SOURCE_INVALID",
              message: `Evidence Part ${target.part_id} of Message ${target.message_id} is not causal to the selected sources`,
            })
        }
        const { orderKey: inputOrderKey, ...inputFields } = input
        const { orderKey: finalOrderKey, acceptedInputMessageIDs, ...finalFields } = final
        const wrongInput = await Session.updateMessage({
          ...inputFields,
          id: Identifier.ascending("message"),
          time: { created: Date.now() },
        })
        const wrongFinal = await Session.updateMessage({
          ...finalFields,
          id: Identifier.ascending("message"),
          parentID: wrongInput.id,
          finish: "stop",
          time: { created: Date.now(), completed: Date.now() },
        })
        await expect(
          readAgentMessages(taskID, { sources: [{ kind: "dispatch_result", message_id: wrongFinal.id }] }),
        ).rejects.toMatchObject({
          name: "TaskEvidenceSourceError",
          code: "TASK_EVIDENCE_SOURCE_INVALID",
          message: `Message ${wrongFinal.id} is not a physically settled worker final for Task ${taskID}`,
        })
        if (mode === "coordinated") {
          if (!coordinationRequestID) throw new Error("Expected accepted coordination request")
          const responseCallID = "call_resolve_coordination_116"
          const responseSession = await Session.create({
            kind: "orchestrator",
            parentID: root.id,
            title: "Resolve exact worker coordination",
          })
          const responseReason = "Continue the exact accepted worker after confirming its boundary."
          const responseInput = await Session.updateMessage({
            ...inputFields,
            id: Identifier.ascending("message"),
            sessionID: responseSession.id,
            author: "orchestrator",
            agent: "orchestrator",
            time: { created: Date.now() },
          })
          const responseAssistant = await Session.updateMessage({
            ...finalFields,
            id: Identifier.ascending("message"),
            sessionID: responseSession.id,
            parentID: responseInput.id,
            author: "orchestrator",
            agent: "orchestrator",
            time: { created: Date.now() },
          })
          const responsePart = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: responseSession.id,
            messageID: responseAssistant.id,
            type: "tool",
            callID: responseCallID,
            tool: "respond_agent_coordination",
            state: {
              status: "running",
              input: { decision: "redispatch", request_id: coordinationRequestID, reason: responseReason },
              time: { start: Date.now() },
            },
          })
          const response = await createAgentCoordinationResponse({
            taskID,
            requestID: coordinationRequestID,
            orchestratorSessionID: responseSession.id,
            orchestratorMessageID: responseAssistant.id,
            orchestratorToolCallID: responseCallID,
            orchestratorToolPartID: responsePart.id,
            decision: "redispatch",
            reason: responseReason,
          })
          const nextInput = await Session.updateMessage({
            ...inputFields,
            id: Identifier.ascending("message"),
            time: { created: Date.now() },
          })
          const nextControl = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: worker.id,
            messageID: nextInput.id,
            type: "text",
            kind: "user_content",
            text: "Continue with the confirmed research boundary.",
          })
          if (nextControl.type !== "text") throw new Error("Expected actual continuation control TextPart")
          const nextDispatchID = Identifier.ascending("artifact")
          const nextLineage = recordTestDispatchLineage({
            origin: createDispatchLineageOrigin({
              dispatchID: nextDispatchID,
              taskID,
              orchestratorSessionID: root.id,
              orchestratorMessageID: Identifier.ascending("message"),
              toolPartID: Identifier.ascending("part"),
              toolCallID: "call_dispatch_continuation",
              targetAgentID: cap.identity.agentID,
              projectedWorkerIdentity: cap.identity,
              workScope: { kind: "task" },
              workflowBinding: workflow,
              workflowNodeID: null,
              workflowOccurrenceID: dispatchID,
              continuationOfDispatchID: dispatchID,
              coordinationActionID: response.payload.action_id,
              adapterInput: { question: nextControl.text },
            }),
            childSessionID: worker.id,
          })
          const nextDescriptor = WorkerTurnDescriptor.create({
            sessionID: worker.id,
            payload: {
              ...descriptor.payload,
              messageAuthority: {
                user_message_id: nextInput.id,
                control_text_parts: [{ part_id: nextControl.id, text_sha256: controlTextSHA256(nextControl.text) }],
              },
              dispatchTurn: {
                workflow_binding: workflow,
                workflow_node_id: null,
                workflow_occurrence_id: dispatchID,
                delivery_slice_revision_ids: [],
                evidence_locators: [],
                task_authority: {
                  task_id: taskID,
                  root_session_id: root.id,
                  request_sha256: controlTextSHA256(request),
                  initial_control_text_parts: [],
                },
                kind: "continuation",
                current_dispatch_id: nextDispatchID,
                source_dispatch_id: dispatchID,
                child_session_id: worker.id,
              },
            },
          })
          const nextBody = "Confirmed boundary: the second accepted input has its own final findings."
          const nextFinal = await Session.updateMessage({
            ...finalFields,
            id: Identifier.ascending("message"),
            parentID: nextInput.id,
            time: { created: Date.now() },
          })
          if (nextFinal.role !== "assistant") throw new Error("Expected actual continuation assistant Message")
          const nextText = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: worker.id,
            messageID: nextFinal.id,
            type: "text",
            text: nextBody,
          })
          await Session.updateMessage({
            ...nextFinal,
            finish: "stop",
            time: { ...nextFinal.time, completed: Date.now() },
          })
          const nextStatus = await publishSettledSessionTerminalStatus({
            session: worker,
            taskID,
            inputMessageID: nextInput.id,
            status: { type: "terminal", reason: "completed", final_message_id: nextFinal.id },
          })
          const bothSources = [final.id, nextFinal.id].map(message_id => ({ kind: "dispatch_result" as const, message_id }))
          using history = spyOn(MessageStore, "matching")
          const both = JSON.parse(await readAgentMessages(taskID, { sources: bothSources }))
          const digest = JSON.parse(await readAgentMessages(taskID, { sources: [...bothSources].reverse(), mode: "digest" }))
          expect(digest.digests).toMatchObject([
            { message_id: nextFinal.id, text_digest: { text: nextBody } },
            { message_id: final.id, text_digest: { text: body } },
          ])
          const selected = [earlier.message.id, textOnly.message.id, final.id, nextFinal.id]
          expect(history.mock.results.map(result => {
            if (result.type !== "return") throw result.value
            return result.value.map(item => item.info.id)
          })).toEqual([selected, selected])
          const nextRead = { message_id: nextFinal.id, part_id: nextText.id, field: "text" }
          const chunks = JSON.parse(await readAgentMessages(taskID, {
            sources: bothSources, mode: "reads_only",
            evidence_reads: [nextRead, { message_id: final.id, part_id: text.id, field: "text" }],
          }))
          expect(chunks.evidence_reads.map((chunk: { content: string }) => chunk.content)).toEqual([nextBody, body])
          await expect(readAgentMessages(taskID, { sources, mode: "reads_only", evidence_reads: [nextRead] }))
            .rejects.toMatchObject({
              code: "TASK_EVIDENCE_SOURCE_INVALID",
              message: `Evidence Part ${nextText.id} of Message ${nextFinal.id} is not causal to the selected sources`,
            })
          expect(nextLineage.dispatchID).toBe(nextDispatchID)
          expect(nextStatus).toMatchObject({ type: "terminal", reason: "completed", final_message_id: nextFinal.id })
          expect(both.messages).toMatchObject([
            { message_id: final.id, text: [body], tool_facts: toolFacts },
            { message_id: nextFinal.id, text: [nextBody] },
          ])
          const bothQuotes = await projectSelectedDispatchReportQuotes(
            taskID,
            [final.id, nextFinal.id].map((message_id) => ({
              source: "session_message" as const,
              session_id: worker.id,
              message_id,
            })),
          )
          expect(bothQuotes).toMatchObject({
            reports: [
              { message_id: final.id, text: { content: body } },
              { message_id: nextFinal.id, text: { content: nextBody } },
            ],
          })
          expect(nextDescriptor).toMatchObject({
            sessionID: worker.id,
            payload: {
              messageAuthority: { user_message_id: nextInput.id },
              dispatchTurn: {
                kind: "continuation",
                source_dispatch_id: dispatchID,
                current_dispatch_id: nextDispatchID,
              },
            },
          })
          if (!foreignProject) throw new Error("Expected actual independent foreign Project fixture")
          await Instance.provide({
            directory: foreignProject.path,
            fn: async () => {
              const foreignTaskID = Identifier.ascending("task")
              const foreignRoot = Session.prepareRootNext({
                kind: "root",
                directory: foreignProject.path,
                title: "Foreign reader authority",
                metadata: { taskConfigSnapshot: config },
              })
              const foreignNow = Date.now()
              expect(foreignRoot.projectID).toBe(Project.directoryProjectID(foreignProject.path))
              persistEstablishedTask({
                taskID: foreignTaskID,
                rootSession: foreignRoot,
                now: foreignNow,
                title: foreignRoot.title,
                request: "Read only this Project's accepted Task evidence.",
                productPillar: "work",
                source: "test",
                metadata: { actor: "user" },
                projectID: Instance.project.id,
                packageRevision: cap.packageRevision,
                executionCapsuleBinding: await prepareTaskProcessBinding({
                  mode: "native",
                  taskID: foreignTaskID,
                  projectID: Instance.project.id,
                  rootDirectory: foreignProject.path,
                  packageRevisionSHA256: cap.packageRevision.packageDigest,
                  timeCreated: foreignNow,
                }),
              })
              const foreignRead = readAgentMessages(foreignTaskID, { sources })
              await expect(foreignRead).rejects.toBeInstanceOf(TaskEvidenceSourceError)
              await expect(foreignRead).rejects.toMatchObject({
                code: "TASK_EVIDENCE_SOURCE_INVALID",
                message: `Message ${final.id} is not a physically settled worker final for Task ${foreignTaskID}`,
              })
            },
          })
        }
        if (mode === "completed") {
          // An unrelated actor accepted the same input but owns a separate Tool request.
          const now = Date.now()
          Database.immediateTransaction(db => db.insert(PartTable).values({
            id: otherTool.id, message_id: wrongInput.id, time_created: now, time_updated: now,
            data: { type: "text", text: "Conflicting owner on peer report" },
          }).run())
          await expect(MessageStore.get({ sessionID: worker.id, messageID: otherActor.message.id }))
            .rejects.toThrow(`Part ${otherTool.id} has conflicting persisted owners`)
          await checkPeerRead()
          const digest = JSON.parse(await readAgentMessages(taskID, { sources, mode: "digest" }))
          expect(digest.digests[0]).toMatchObject({
            message_id: final.id, tool_summary: { total_calls: 1, completed_calls: 1, tools_used: ["read"] },
          })
          expect(JSON.parse(await readAgentMessages(taskID, { sources }))).toEqual(read)
        }
        if (correction) {
          const copied = await Session.updateMessage({
            ...otherInputFields, id: Identifier.ascending("message"), time: { created: Date.now() },
            extra: { workerTurnDescriptor: { id: descriptor.id, hash: descriptor.hash } },
          })
          const invalid = await narration("Misplaced reference.", copied.id)
          const { orderKey, ...step } = invalid.message
          const mixed = await Session.beginAssistantReply({
            ...step, id: Identifier.ascending("message"), time: { created: Date.now() },
            acceptedInputMessageIDs: [input.id, copied.id],
          })
          if (mixed.role !== "assistant") throw new Error("Expected a reply to both accepted inputs")
          for (const reply of [invalid.message, mixed]) {
            await Session.updateMessage({ ...reply, time: { ...reply.time, completed: Date.now() }, finish: "tool-calls" })
          }
          const misplaced = `descriptor ${descriptor.id} does not belong to input ${copied.id}`
          const ambiguous = "Multiple accepted inputs carry worker descriptors"
          expect(await Session.snapshotAssistantMessage({ sessionID: worker.id, messageID: invalid.message.id }))
            .toMatchObject({ finished: false, reason: "worker_descriptor_invalid", error: misplaced })
          expect(await Session.snapshotAssistantMessage({ sessionID: worker.id, messageID: mixed.id }))
            .toMatchObject({ finished: false, reason: "worker_descriptor_ambiguous", error: ambiguous })
          const refs = (await describeTask(taskID)).agent_message_refs
          expect(refs?.find(entry => entry.message_id === invalid.message.id))
            .toMatchObject({ worker_turn_descriptor_id: descriptor.id, worker_turn_descriptor_error: misplaced })
          expect(refs?.find(entry => entry.message_id === mixed.id))
            .toMatchObject({ parent_message_id: copied.id, worker_turn_descriptor_error: ambiguous })
        }
      },
    })
  }, 30_000)
}
