import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  ArtifactReferenceResolutionError,
  resolveMissionArtifactReadAcceptancesBeforeCompletion,
  resolvePanelArtifactLocatorReferenceBeforeRead,
  resolvePanelArtifactReadReferencesBeforeAction,
} from "@/agent/artifact-read-facts"
import { completedToolOutputsBeforeActionInTransaction } from "@/agent/artifact-provenance-facts"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { normalizeToolResult } from "@/session/tool-result-normalization"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Artifact read facts from provider Tool input", () => {
  test("audits a completed panel read from its exact discriminated-union branch", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({
          kind: "mission",
          title: "Provider read facts",
          metadata: {
            mission: {
              id: "provider-read-facts",
              channelKey: "mission:provider-read-facts",
              cwd: project.path,
              productPillar: "code",
              visibleExpertSquadIDs: ["base"],
            },
          },
        })
        const now = Date.now()
        const taskID = Identifier.ascending("task")
        const locatorRef = "al_1234567890abcdef"
        const readRef = "ar_1234567890abcdef"
        const taskObservation = {
          taskID,
          latestIngressID: "ingress_provider_read_fact",
          latestArtifactRevision: 7,
          latestOrchestratorMessageID: Identifier.ascending("message"),
          settled: true,
        }
        const locator = {
          source: "engine_artifact" as const,
          artifact_id: "art_provider_read_fact",
          catalog_revision: 7,
          expected_sha256: "b".repeat(64),
        }
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const readMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "mission",
          time: { created: now + 1 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          finish: "tool-calls",
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: readMessage.id,
          type: "tool",
          callID: "call_unrelated_panel_fact",
          tool: "panel_query_task",
          state: {
            status: "completed",
            input: { taskID: "unrelated" },
            output: JSON.stringify({ ok: true }),
            title: "Unrelated panel fact",
            metadata: { truncated: false },
            time: { start: now + 1, end: now + 2 },
          },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: readMessage.id,
          type: "tool",
          callID: "call_provider_read_fact",
          tool: "panel_read_task_artifact",
          state: {
            status: "completed",
            input: {
              taskID,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              byte_offset: 0,
              max_bytes: 65_536,
              delivery: "inline",
            },
            output: JSON.stringify({
              taskID,
              task_observation: taskObservation,
              artifact_transport_version: 2,
              artifact_locator_ref: locatorRef,
              artifact_read_ref: readRef,
              locator,
              media_type: "application/json",
              byte_start: 0,
              byte_end: 1,
              next_offset: null,
              total_bytes: 1,
              complete: true,
              sha256: locator.expected_sha256,
              text: "x",
              attachment: false,
            }),
            title: "Task Artifact",
            metadata: { truncated: false },
            time: { start: now + 1, end: now + 2 },
          },
        })
        const batchLocators = [0, 1].map((index) => ({ ...locator, artifact_id: "art_batch_" + index }))
        const batchInputs = batchLocators.map((_, index) => ({
          taskID,
          artifact_transport_version: 2,
          artifact_locator_ref: "al_batchreference0" + index,
          byte_offset: 0,
          max_bytes: 64,
          delivery: "inline",
        }))
        const batchReferences = ["ar_batchreference00", "ar_batchreference01"]
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: readMessage.id,
          type: "tool",
          callID: "call_batch_read_facts",
          tool: "panel_read_task_artifact",
          state: {
            status: "completed",
            input: { reads: batchInputs },
            title: "Batch reads",
            metadata: { truncated: false },
            output: JSON.stringify({
              results: batchLocators.map((current, index) => ({
                request_index: index,
                value: {
                  taskID,
                  task_observation: taskObservation,
                  artifact_transport_version: 2,
                  artifact_locator_ref: batchInputs[index]!.artifact_locator_ref,
                  artifact_read_ref: batchReferences[index],
                  locator: current,
                  media_type: "application/json",
                  byte_start: 0,
                  byte_end: 1,
                  next_offset: null,
                  total_bytes: 1,
                  complete: true,
                  sha256: current.expected_sha256,
                  text: "x",
                  attachment: false,
                },
              })),
              complete: true,
              next_reads: [],
            }),
            time: { start: now + 1, end: now + 2 },
          },
        })
        const deferredReadRef = "ar_deferredread0000"
        const deferredCallID = "call_provider_deferred_read_fact"
        const deferredRefs = [deferredReadRef, "ar_deferredread0001", "ar_deferredread0002", "ar_deferredread0003"]
        const deferredValue = (reference: string) => ({
          taskID,
          task_observation: taskObservation,
          artifact_transport_version: 2,
          artifact_locator_ref: locatorRef,
          artifact_read_ref: reference,
          locator,
          media_type: "application/json",
          byte_start: 0,
          byte_end: 1,
          next_offset: null,
          total_bytes: 1,
          complete: true,
          sha256: locator.expected_sha256,
          text: "x",
          attachment: false,
        })
        const deferredInput = {
          taskID,
          artifact_transport_version: 2,
          artifact_locator_ref: locatorRef,
          byte_offset: 0,
          max_bytes: 65_536,
          delivery: "inline",
        }
        const unsubscribe = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) =>
          PermissionAuthority.reply({
            requestID: properties.id,
            decision: "allow_once",
            actorID: "artifact-read-fixture",
            autoReply: false,
          }).then(() => undefined),
        )
        try {
          for (const [index, reference] of deferredRefs.entries()) {
            const part = {
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: readMessage.id,
              type: "tool" as const,
              callID: index === 0 ? deferredCallID : Identifier.ascending("call"),
              tool: "panel_read_task_artifact",
            }
            await Session.updatePart({
              ...part,
              state: { status: "running", input: deferredInput, time: { start: now + 2 } },
            })
            const value = deferredValue(reference)
            const output = JSON.stringify(value)
            const receipt = [
              { title: "Deferred Task Artifact", output, metadata: { truncated: false } },
              { text: output },
              output,
              { output: value },
            ][index]!
            const result = await PermissionAuthority.authorizeAndExecute({
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: readMessage.id,
              toolCallID: part.callID,
              toolPartID: part.id,
              providerKind: "projected",
              providerID: "provider-read-facts",
              providerDigest: "provider-read-facts",
              toolName: part.tool,
              args: deferredInput,
            }, async () => receipt)
            expect(result).toEqual(receipt)
            const normalized = normalizeToolResult(result)
            expect(normalized.output).toBe(output)
            await Session.updatePart({
              ...part,
              state: {
                status: "completed", input: deferredInput,
                title: normalized.title, metadata: normalized.metadata, output: normalized.output,
                time: { start: now + 2, end: now + 3 },
              },
            })
          }
        } finally {
          unsubscribe()
        }
        const permissionHistory = await PermissionAuthority.history()
        const permissionRequestID = permissionHistory.find((event) => event.tool_call_id === deferredCallID)!.request_id
        const execution = permissionHistory.find((event) =>
          event.request_id === permissionRequestID && event.event_type === "execution_succeeded")!
        const permissionAttemptID = execution.attempt_id
        expect(execution.outcome_slot).toBe(permissionAttemptID)
        expect(permissionHistory.filter((event) => event.request_id === permissionRequestID)
          .map((event) => event.event_type)).toEqual([
          "execution_succeeded", "execution_started", "allowed_once", "requested",
        ])
        const deferredReferencePlan = Database.allFinalized<{ detail: string }>(
          `
          EXPLAIN QUERY PLAN
          SELECT attempt_id
          FROM permission_execution_result
          WHERE CASE
            WHEN json_extract(result, '$.kind') = 'json'
              AND json_valid(json_extract(result, '$.value.output'))
            THEN json_extract(json_extract(result, '$.value.output'), '$.artifact_read_ref')
          END = '${deferredReadRef}'
        `,
        ).map((row) => row.detail)
        expect(deferredReferencePlan.join("\n")).toContain("permission_execution_result_artifact_read_reference_idx")
        const deferredOutcomePlan = Database.allFinalized<{ detail: string }>(
          `
          EXPLAIN QUERY PLAN
          SELECT request_part_id
          FROM tool_part_outcome
          WHERE json_extract(data, '$.resultAttemptID') = '${permissionAttemptID}'
        `,
        ).map((row) => row.detail)
        expect(deferredOutcomePlan.join("\n")).toContain("tool_part_outcome_result_attempt_idx")
        const activeLocator = {
          ...locator,
          artifact_id: "art_active_observation",
          expected_sha256: createHash("sha256").update("{}").digest("hex"),
        }
        const activeReadRef = "ar_activeinspect001"
        const terminalPartialRef = "ar_terminalpartial1"
        for (const active of [true, false]) {
          const reference = active ? activeReadRef : terminalPartialRef
          const byteStart = active ? 0 : 1
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: readMessage.id,
            type: "tool",
            callID: `read-observation-${active}`,
            tool: "panel_read_task_artifact",
            state: {
              status: "completed",
              input: {
                taskID,
                artifact_transport_version: 2,
                artifact_locator_ref: locatorRef,
                byte_offset: byteStart,
                max_bytes: 65536,
                delivery: "inline",
              },
              output: JSON.stringify({
                taskID,
                task_observation: { ...taskObservation, settled: !active },
                artifact_transport_version: 2,
                artifact_locator_ref: locatorRef,
                artifact_read_ref: reference,
                locator: activeLocator,
                media_type: "application/json",
                byte_start: byteStart,
                byte_end: 2,
                next_offset: null,
                total_bytes: 2,
                complete: true,
                sha256: activeLocator.expected_sha256,
                text: active ? "{}" : "}",
                attachment: false,
              }),
              title: "Local observation fact fixture",
              metadata: {},
              time: { start: now + 2, end: now + 3 },
            },
          })
        }
        if (readMessage.role !== "assistant") throw new Error("Expected the Mission evidence step")
        await Session.updateMessage({
          ...readMessage,
          time: { ...readMessage.time, completed: now + 3 },
          finish: "tool-calls",
        })
        const mutationMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          parentID: user.id,
          role: "assistant",
          author: "mission",
          time: { created: now + 3 },
          agent: "mission",
          providerID: "openai",
          modelID: "gpt-5.6-terra",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: mutationMessage.id,
          type: "step-start",
        })
        const mutationPart = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: mutationMessage.id,
          type: "tool",
          callID: "complete-panel-action",
          tool: "panel_complete_mission",
          state: { status: "running", input: {}, time: { start: now + 4 } },
        })

        Database.close()
        expect(resolvePanelArtifactReadReferencesBeforeAction({
          sessionID: session.id, assistantMessageID: mutationMessage.id, toolPartID: mutationPart.id,
          taskID, observation: { task_observation: { ...taskObservation, settled: false } }, references: [activeReadRef],
        })).toEqual(new Map([[activeReadRef, activeLocator]]))
        expect(() =>
          resolveMissionArtifactReadAcceptancesBeforeCompletion({
            sessionID: session.id,
            assistantMessageID: mutationMessage.id,
            toolPartID: mutationPart.id,
            acceptances: [{ taskID, taskObservation, references: [activeReadRef] }],
          }),
        ).toThrow("Artifact read does not belong to the accepted Task observation")
        let locatorError: unknown
        try {
          resolvePanelArtifactLocatorReferenceBeforeRead({
            sessionID: session.id, assistantMessageID: mutationMessage.id, toolPartID: mutationPart.id,
            taskID, reference: locatorRef,
          })
        } catch (error) { locatorError = error }
        expect(locatorError).toBeInstanceOf(ArtifactReferenceResolutionError)
        expect(locatorError).toMatchObject({
          code: "ARTIFACT_REFERENCE_UNRESOLVED", reference: locatorRef,
          message: `Panel Artifact locator reference is not a prior persisted catalog fact for Task ${taskID} in the current physical Turn of Session ${session.id}: ${locatorRef}`,
        })
        {
          const db = Database.use(db => db)
          using queries = spyOn(db, "select")
          const selected = resolvePanelArtifactReadReferencesBeforeAction({
            sessionID: session.id, assistantMessageID: mutationMessage.id, toolPartID: mutationPart.id,
            taskID, observation: { task_observation: taskObservation },
            references: [batchReferences[1]!, ...deferredRefs, readRef, batchReferences[0]!],
          })
          // Assistant, request, provider boundary and one joined read of all receipts.
          expect(queries.mock.calls).toHaveLength(4)
          expect([...selected.entries()]).toEqual([
            [batchReferences[1], batchLocators[1]], ...deferredRefs.map<[string, typeof locator]>(reference => [reference, locator]),
            [readRef, locator], [batchReferences[0], batchLocators[0]],
          ])
        }
        Database.transaction(db => {
          using queries = spyOn(db, "select")
          const outputs = completedToolOutputsBeforeActionInTransaction(db, {
            sessionID: session.id, assistantMessageID: mutationMessage.id, toolPartID: mutationPart.id,
            toolNames: ["panel_read_task_artifact"],
          })
          expect(outputs).toEqual(expect.arrayContaining(deferredRefs.map(deferredValue)))
          expect(queries.mock.calls).toHaveLength(4)
        })
        let partialReadError: unknown
        try {
          resolvePanelArtifactReadReferencesBeforeAction({
            sessionID: session.id,
            assistantMessageID: mutationMessage.id,
            toolPartID: mutationPart.id,
            taskID,
            observation: { task_observation: taskObservation },
            references: [terminalPartialRef],
          })
        } catch (error) { partialReadError = error }
        expect(partialReadError).toBeInstanceOf(ArtifactReferenceResolutionError)
        expect(partialReadError).toMatchObject({
          code: "ARTIFACT_REFERENCE_UNRESOLVED", reference: terminalPartialRef,
          message: `Panel Artifact read reference is not backed by a complete persisted read for Task ${taskID} at the requested Task observation in the current physical Turn of Session ${session.id}: ${terminalPartialRef}`,
        })
        expect(
          resolveMissionArtifactReadAcceptancesBeforeCompletion({
            sessionID: session.id,
            assistantMessageID: mutationMessage.id,
            toolPartID: mutationPart.id,
            acceptances: [
              {
                taskID,
                taskObservation,
                references: deferredRefs,
              },
            ],
          }),
        ).toEqual([{ taskID, evidenceLocators: [locator] }])
        expect(
          resolveMissionArtifactReadAcceptancesBeforeCompletion({
            sessionID: session.id,
            assistantMessageID: mutationMessage.id,
            toolPartID: mutationPart.id,
            acceptances: [{ taskID, taskObservation, references: batchReferences }],
          }),
        ).toEqual([{ taskID, evidenceLocators: batchLocators }])
        expect(
          resolveMissionArtifactReadAcceptancesBeforeCompletion({
            sessionID: session.id,
            assistantMessageID: mutationMessage.id,
            toolPartID: mutationPart.id,
            acceptances: [{ taskID, taskObservation, references: [batchReferences[1]!] }],
          }),
        ).toEqual([{ taskID, evidenceLocators: [batchLocators[1]] }])
        const nextInput = await Session.updateMessage({ id: Identifier.ascending("message"), sessionID: session.id,
          role: "user", author: "user", agent: "mission", model: { providerID: "openai", modelID: "gpt-5.6-terra" },
          time: { created: now + 5 } })
        const later = await Session.updateMessage({ id: Identifier.ascending("message"), sessionID: session.id,
          parentID: nextInput.id, role: "assistant", author: "mission", agent: "mission",
          providerID: "openai", modelID: "gpt-5.6-terra", path: { cwd: project.path, root: project.path },
          cost: 0, tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          time: { created: now + 6 } })
        await Session.updatePart({ id: Identifier.ascending("part"), sessionID: session.id, messageID: later.id, type: "step-start" })
        const laterPart = await Session.updatePart({ id: Identifier.ascending("part"), sessionID: session.id,
          messageID: later.id, type: "tool", tool: "panel_complete_mission", callID: "later-completion",
          state: { status: "running", input: {}, time: { start: now + 7 } } })
        expect(resolveMissionArtifactReadAcceptancesBeforeCompletion({
          sessionID: session.id, assistantMessageID: later.id, toolPartID: laterPart.id,
          acceptances: [{ taskID, taskObservation, references: batchReferences }],
        })).toEqual([{ taskID, evidenceLocators: batchLocators }])
      },
    })
  })
})
