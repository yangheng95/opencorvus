import { registerFixtureModel } from "./fixture/controlled-streaming-provider"
import { Session } from "@/session"
import { PanelLeafTools } from "@/tool/panel"
import { Tool } from "@/tool/tool"
import { panelLeafToolID, type PanelActionID } from "@/panel/action-ids"
import { afterEach, expect, test } from "bun:test"
import { ArtifactReadInputSchema, type ArtifactReadLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { recordEngineArtifact, updateEngineArtifact } from "@/engine/artifact"
import { EngineArtifactTable, EngineControlActivationLeaseTable, EngineTaskRootIngressTable } from "@/engine/engine.sql"
import { requireTask } from "@/engine/store"
import { currentTaskObservationAnchor } from "@/engine/task-observation"
import {
  TestHooks,
  readTaskRootIngressEvidence,
  reconcileTaskControlPlane,
  taskControlDriverSnapshot,
} from "@/engine/task-root-ingress-delivery"
import { projectTaskRootIngress } from "@/engine/task-root-fact-store"
import { Identifier } from "@/id/id"
import { materializeMissionAcceptanceGap, type MissionAcceptanceGapInput } from "@/mission/acceptance-gap"
import { readLatestTaskAcceptanceLedger, readTaskAcceptanceLedgerArtifact } from "@/mission/acceptance-ledger"
import { readMissionAcceptanceExtensionOutcome } from "@/mission/acceptance-extension"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { InstanceBootstrap } from "@/project/bootstrap"
import { SessionWake } from "@/session/wake"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { currentOrchestratorControlMessage, renderWakeProvenanceNotice } from "@/orchestrator/agent"
import type { OrchestratorEvent } from "@/engine/orchestrator-event"
import { taskOrchestratorSession } from "@/orchestrator/task-session"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"

async function settleScriptedStatusInput(input: {
  taskID: string
  event: OrchestratorEvent
  wakeID: string
  activationID: string
  predecessorID: string
  directory: string
}) {
  const { taskID, event, wakeID, activationID, predecessorID } = input
  const scheduler = await taskOrchestratorSession(requireTask(taskID))
  const control = currentOrchestratorControlMessage(event, taskID, wakeID, predecessorID)
  if (!control) throw new Error("Expected the current source-backed control occurrence")
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: scheduler.id,
      role: "user",
      author: "orchestrator",
      time: { created: Date.now() },
      agent: "orchestrator",
      model: { providerID: "firmware", modelID: "gpt-5" },
      extra: control.extra,
    },
    parts: [
      {
        id: control.partID,
        sessionID: scheduler.id,
        messageID: control.messageID,
        type: "text",
        text: control.text,
        kind: "control",
        source: "system",
      },
    ],
  })
  const now = Date.now()
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: scheduler.id,
    parentID: control.messageID,
    role: "assistant",
    author: "orchestrator",
    time: { created: now },
    agent: "orchestrator",
    providerID: "firmware",
    modelID: "gpt-5",
    path: { cwd: input.directory, root: input.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    activationID,
  })
  if (assistant.role !== "assistant") throw new Error("Expected the persisted scheduler reply")
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: scheduler.id,
    messageID: assistant.id,
    type: "text",
    text: "LOCAL PROTOCOL TEST: status observation returned.",
    time: { start: now, end: Date.now() },
  })
  await Session.updateMessage({
    ...assistant,
    finish: "stop",
    time: { ...assistant.time, completed: Date.now() },
  })
  return { finalMessageID: assistant.id }
}

type MissionAcceptanceCriterionInput = MissionAcceptanceGapInput["criteria"][number]

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

// Public service and real Tool/reconciler contract. The scripted participant is
// explicit test input, not an LLM. No direct Task/Protocol/ledger table writes.
for (const recoverLostActivation of [false, true] as const)
  test(`Mission task_owner extension applies in order, rejects stale CAS, and respects stop fence (lostActivation=${recoverLostActivation})`, async () => {
    await using project = await memoryProject()
    await registerFixtureModel(project.path, { providerID: "firmware", modelID: "gpt-5" })
    await Instance.provide({
      directory: project.path,
      init: InstanceBootstrap,
      fn: async () => {
        let phase = "setup"
        const trace = (next: string, details: Record<string, unknown> = {}) => {
          phase = next
          console.log("acceptance-extension", JSON.stringify({ recoverLostActivation, phase, ...details }))
        }
        const initialFinished = Promise.withResolvers<void>()
        const repairStarted = Promise.withResolvers<void>()
        const releaseRepair = Promise.withResolvers<void>()
        const extensionFinished = Promise.withResolvers<void>()
        const applicationObserved = Promise.withResolvers<void>()
        const runnerFailure = Promise.withResolvers<never>()
        // The scripted participant owns these receivers; background faults
        // must reach them instead of becoming an unrelated hook timeout.
        void runnerFailure.promise.catch(() => undefined)
        const awaitParticipant = <T>(completion: Promise<T>) => Promise.race([completion, runnerFailure.promise])
        let extensionActivations = 0
        let cancellationStarted = Promise.withResolvers<void>()
        let releaseCancellation = Promise.withResolvers<void>()
        let holdCancellation = false
        let normalLeaseMilliseconds: number | undefined
        using _loop = TestHooks.replaceTaskIngressRunner({
          runner: async (input) => {
            const { taskID, event, wakeID, activationID, predecessorID } = input
            try {
              if (!event) throw new Error("Expected the admitted Mission ingress event")
              trace("runner:start", {
                taskID, wakeID, activationID,
                resume: Boolean(event.missionAcceptanceResume),
                extension: Boolean(event.missionAcceptanceExtension),
              })
              if (!wakeID || !activationID || !predecessorID) throw new Error("Expected real ingress identity")
              const lease = Database.use((db) => db.select().from(EngineControlActivationLeaseTable)
                .where(eq(EngineControlActivationLeaseTable.id, activationID)).get())!
              const leaseDuration = lease.expires_at - lease.time_activated
              normalLeaseMilliseconds ??= leaseDuration
              if (event.missionAcceptanceResume) {
                if (holdCancellation) {
                  cancellationStarted.resolve()
                  await Promise.race([
                    releaseCancellation.promise,
                    new Promise<void>((resolve) =>
                      input.signal?.addEventListener("abort", () => resolve(), { once: true }),
                    ),
                  ])
                  return {}
                }
                repairStarted.resolve()
                await releaseRepair.promise
              }
              if (event.missionAcceptanceExtension) {
                extensionActivations += 1
                const lostActivation = recoverLostActivation && extensionActivations === 1
                expect(leaseDuration).toBe(lostActivation ? 1500 : normalLeaseMilliseconds)
                // The first applied input deliberately loses its runner before a decision.
                // Recovery reloads the same immutable application with normal lease timing.
                if (lostActivation) {
                  applicationObserved.resolve()
                  return {}
                }
                const current = readLatestTaskAcceptanceLedger(taskID)!
                expect({
                  actual: event.missionAcceptanceExtension.acceptanceLedgerRevisionArtifactID,
                  current: current.artifactID,
                }).toEqual({ actual: current.artifactID, current: current.artifactID })
                expect(renderWakeProvenanceNotice(event, taskID, wakeID)).toContain(
                  "Current Mission acceptance extension:",
                )
              }
              trace("runner:settle", { taskID, wakeID, activationID })
              const result = await settleScriptedStatusInput({
                taskID,
                event,
                wakeID,
                activationID,
                predecessorID,
                directory: project.path,
              })
              trace("runner:settled", { taskID, wakeID, activationID })
              initialFinished.resolve()
              if (event.missionAcceptanceExtension) extensionFinished.resolve()
              return result
            } catch (error) {
              console.error("acceptance-extension-runner-failed", { taskID, wakeID, activationID, error })
              runnerFailure.reject(error)
              throw error
            }
          },
        })
        const mission = await ensureMissionSession({
          missionID: "local-extension-mission",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        const opened = await openMissionThroughRealWake({
          missionID: mission.missionID,
          sessionID: mission.id,
          source: "mission.dispatch",
          requestID: "local-extension-open",
        })
        using _missionLoop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
        const taskID = await EngineService.createTask(
          {
            requestID: Identifier.ascending("artifact"),
            title: "Local extension protocol",
            request: "LOCAL PROTOCOL TEST: observe supplied A and initialize B.",
            productPillar: "code",
            model: "firmware/gpt-5",
            promptProfile: "base",
          },
          {
            actor: "mission",
            sessionID: mission.id,
            openedOccurrence: { eventID: opened.eventID, operationID: opened.operationID },
          },
        )
        const diagnostic = setInterval(() => {
          try {
            const ingresses = Database.use((db) => db.select({ id: EngineTaskRootIngressTable.id })
              .from(EngineTaskRootIngressTable).where(eq(EngineTaskRootIngressTable.task_id, taskID)).all())
            console.log("acceptance-extension-state", JSON.stringify({
              recoverLostActivation, phase, taskID,
              activity: requireTask(taskID).activity_status, driver: taskControlDriverSnapshot(),
              ingresses: ingresses.map(({ id }) => ({
                id, projection: projectTaskRootIngress(id, Date.now(), readTaskRootIngressEvidence),
              })),
            }))
          } catch (error) {
            console.error("acceptance-extension-diagnostic", error)
          }
        }, 10_000)
        diagnostic.unref()
        try {
          trace("await:initial")
          await awaitParticipant(initialFinished.promise)
          await reconcileTaskControlPlane(taskID)
          const locators = new Map<string, ArtifactReadLocator>()
          for (const name of ["A", "A-review", "B", "A-counter", "B2", "C"]) {
            const id = recordEngineArtifact({
              taskID,
              kind: "expert_output",
              label: name,
              payload: { scope: "local_protocol_test", name },
              timeCreated: Date.now(),
            })
            const row = Database.use((db) =>
              db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, id)).get(),
            )!
            locators.set(`ar_local_${name}`, {
              source: "engine_artifact",
              artifact_id: id,
              catalog_revision: row.catalog_revision,
              expected_sha256: row.payload_sha256,
            })
          }
          const settledAnchor = currentTaskObservationAnchor(taskID)
          const responsibility = { kind: "task_owner" as const }
          const common = {
            responsibility,
            repair_evidence_read_refs: [],
            invalidating_evidence_read_refs: [],
            irreducible_blocker_evidence_read_refs: [],
          }
          const a: MissionAcceptanceCriterionInput = {
            ...common,
            criterion_id: "A",
            state: "accepted",
            finding: "Test A accepted",
            observation_evidence_read_refs: ["ar_local_A"],
            resolution_evidence_read_refs: ["ar_local_A-review"],
          }
          const b: MissionAcceptanceCriterionInput = {
            ...common,
            criterion_id: "B",
            state: "open",
            disposition: "unresolved",
            finding: "Test B incomplete",
            observation_evidence_read_refs: ["ar_local_B"],
            resolution_evidence_read_refs: [],
            repair_action: { operation: "initialize", target: "B", expected_evidence_kind: "B-result", parameters: {} },
          }
          const materialize = (
            criteria: MissionAcceptanceCriterionInput[],
            gapID: string,
            reviewedTaskObservation = settledAnchor,
          ) =>
            materializeMissionAcceptanceGap({
              reviewedTaskObservation,
              evidenceByReadReference: locators,
              gap: { gap_id: gapID, current_ledger_revision_artifact_id: null, criteria },
            })
          const importer = {
            missionID: mission.missionID,
            sessionID: mission.id,
            messageID: "msg_local_extension_driver",
            toolCallID: "local-extension-driver-resume",
          }
          // Complete reads by the Native API driver are not claimed as Panel read refs.
          for (const locator of locators.values())
            await EngineService.readMissionTaskArtifact({
              taskID,
              importer,
              read: ArtifactReadInputSchema.parse({ locator }),
            })
          const first = await EngineService.resumeMissionTask({
            taskID,
            importer,
            toolPartID: "prt_local_extension_resume",
            reviewedTaskObservation: settledAnchor,
            expectedAcceptanceLedgerArtifactID: null,
            acceptanceGap: materialize([a, b], "local-initial"),
            completeEvidenceLocators: [...locators.values()],
          })
          trace("await:repair")
          await awaitParticipant(repairStarted.promise)
          const original = readLatestTaskAcceptanceLedger(taskID)!
          const reopened: MissionAcceptanceCriterionInput = {
            ...a,
            state: "open",
            disposition: "stale_evidence",
            finding: "Test counterevidence invalidates A",
            invalidating_evidence_read_refs: ["ar_local_A-counter"],
            repair_action: {
              operation: "reconcile",
              target: "A",
              expected_evidence_kind: "A-reconciled",
              parameters: {},
            },
          }
          const gap = materialize([reopened, b], "local-extension")
          const activeAnchor = currentTaskObservationAnchor(taskID)
          for (const locator of locators.values())
            await EngineService.readMissionTaskArtifact({
              taskID,
              importer,
              read: ArtifactReadInputSchema.parse({ locator }),
            })
          // Scripted Mission participant calls actual query/catalog/read/extension leaves.
          // Every read ref and application receipt below is generated by production code.
          const parent = (await Session.messages({ sessionID: mission.id })).find((row) => row.info.role === "user")!
            .info.id
          const caller = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: mission.id,
            parentID: parent,
            role: "assistant",
            author: "mission",
            time: { created: Date.now() },
            agent: "mission",
            providerID: "firmware",
            modelID: "gpt-5",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          const panelCall = async (action: PanelActionID, input: Record<string, unknown>) => {
            const id = panelLeafToolID(action)
            const leaf = await PanelLeafTools.find((entry) => entry.id === id)!.init({ agentID: "mission" })
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: mission.id,
              messageID: caller.id,
              type: "step-start",
            })
            const callID = Identifier.ascending("part")
            const part = await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: mission.id,
              messageID: caller.id,
              type: "tool",
              callID,
              tool: id,
              state: { status: "running", input, time: { start: Date.now() } },
            })
            if (part.type !== "tool" || part.state.status !== "running") throw new Error(`Expected a running ${id} call`)
            const result = await leaf.execute(input, {
              sessionID: mission.id,
              messageID: caller.id,
              callID,
              agent: "mission",
              abort: new AbortController().signal,
              messages: [],
              executionSurface: Tool.executionSurface([id], []),
              extra: { surface: "panel" },
              metadata() {},
            })
            await Session.updatePart({
              ...part,
              state: {
                status: "completed",
                input,
                output: result.output,
                title: result.title,
                metadata: result.metadata,
                time: { start: part.state.time.start, end: Date.now() },
              },
            })
            return JSON.parse(result.output)
          }
          await panelCall("query_task", { taskIDs: [taskID] })
          const catalog = await panelCall("query_task_artifacts", { queries: [{ taskID, page_number: 1 }] })
          const refs = new Map<string, string>()
          for (const [driverRef, locator] of locators) {
            const entry = catalog.results[0].value.entries.find(
              (entry: { locator: { artifact_id: string }; artifact_locator_ref: string }) =>
                entry.locator.artifact_id === (locator as { artifact_id: string }).artifact_id,
            )
            if (!entry) throw new Error("Test evidence missing from real catalog page")
            const read = await panelCall("read_task_artifact", {
              reads: [
                {
                  taskID,
                  artifact_transport_version: 2,
                  artifact_locator_ref: entry.artifact_locator_ref,
                  byte_offset: 0,
                  max_bytes: 65536,
                  delivery: "inline",
                },
              ],
            })
            expect(read.results[0].value.complete).toBe(true)
            refs.set(driverRef, read.results[0].value.artifact_read_ref)
          }
          const panelCriteria = [reopened, b].map((criterion) =>
            Object.fromEntries(
              Object.entries(criterion).map(([key, value]) => [
                key,
                key.endsWith("_read_refs") ? (value as string[]).map((ref) => refs.get(ref)!) : value,
              ]),
            ),
          )
          const accepted = await panelCall("extend_task_acceptance", {
            taskID,
            acceptance_gap: {
              gap_id: gap.gap_id,
              current_ledger_revision_artifact_id: original.artifactID,
              criteria: panelCriteria,
            },
          })
          const request = {
            taskID,
            importer: { ...importer, messageID: accepted.panel_message_id, toolCallID: accepted.tool_call_id },
            toolPartID: accepted.tool_part_id,
            observedTaskAnchor: activeAnchor,
            expectedAcceptanceLedgerArtifactID: original.artifactID,
            acceptanceGap: gap,
            completeEvidenceLocators: [...locators.values()],
          }
          const competingInput = {
            ...request,
            importer: { ...importer, toolCallID: "local-extension-driver-2" },
            toolPartID: "prt_local_extension_2",
          }
          const [competing, concurrentReplay] = await Promise.all([
            EngineService.extendMissionTaskAcceptance(competingInput),
            EngineService.extendMissionTaskAcceptance(competingInput),
          ])
          expect(concurrentReplay.request_artifact_id).toBe(competing.request_artifact_id)
          expect(() => updateEngineArtifact({ id: accepted.request_artifact_id, label: "changed-request" })).toThrow(
            "Mission acceptance extension facts are immutable",
          )
          await expect(
            EngineService.extendMissionTaskAcceptance({
              ...request,
              importer: { ...importer, missionID: "another-mission", toolCallID: "local-wrong-owner" },
            }),
          ).rejects.toThrow("outside Mission another-mission lineage")
          await expect(
            EngineService.extendMissionTaskAcceptance({
              ...request,
              importer: { ...importer, toolCallID: "local-stale-anchor" },
              observedTaskAnchor: settledAnchor,
            }),
          ).rejects.toThrow("observed state changed")
          const changedB = { ...b, finding: "Changed in-flight B grant" }
          await expect(
            EngineService.extendMissionTaskAcceptance({
              ...request,
              importer: { ...importer, toolCallID: "local-change-open" },
              acceptanceGap: materialize([reopened, changedB], "invalid-change"),
            }),
          ).rejects.toThrow("preserve open criterion B")
          expect({
            application: accepted.application,
            revision: readLatestTaskAcceptanceLedger(taskID)!.revision.revision,
          }).toEqual({ application: { kind: "pending" }, revision: 1 })
          expect(
            projectTaskRootIngress(first.ingress_artifact_id, Date.now(), readTaskRootIngressEvidence),
          ).toMatchObject({ state: "leased" })
          {
            using _lostActivationLease = recoverLostActivation
              ? TestHooks.replaceLeaseTiming({ leaseMilliseconds: 1500, renewalMilliseconds: 250 })
              : undefined
            trace("release:repair")
            releaseRepair.resolve()
            if (recoverLostActivation) await awaitParticipant(applicationObserved.promise)
          }
          if (recoverLostActivation) {
            await new Promise((resolve) => setTimeout(resolve, 1700))
            await reconcileTaskControlPlane(taskID)
          }
          trace("await:extension")
          await awaitParticipant(extensionFinished.promise)
          trace("reconcile:extension")
          await reconcileTaskControlPlane(taskID)
          expect(extensionActivations).toBe(recoverLostActivation ? 2 : 1)
          const revised = readLatestTaskAcceptanceLedger(taskID)!
          expect(revised.revision).toMatchObject({
            protocol: "task-acceptance-ledger-v3",
            revision: 2,
            previous_revision_artifact_id: original.artifactID,
            gap: {
              criteria: [
                { criterion_id: "A", state: "open", disposition: "stale_evidence" },
                original.revision.gap.criteria[1],
              ],
            },
          })
          expect(readTaskAcceptanceLedgerArtifact(taskID, original.artifactID)).toEqual(original)
          const replay = await EngineService.extendMissionTaskAcceptance(request)
          expect({ request: replay.request_artifact_id, application: replay.application }).toMatchObject({
            request: accepted.request_artifact_id,
            application: { kind: "applied", ledger_artifact_id: revised.artifactID },
          })
          const rejected = Database.use((db) =>
            readMissionAcceptanceExtensionOutcome(db, taskID, competing.ingress_artifact_id),
          )!
          expect(rejected.outcome.result).toMatchObject({
            kind: "rejected",
            code: "ledger_conflict",
            current_ledger_artifact_id: revised.artifactID,
          })
          expect(
            projectTaskRootIngress(competing.ingress_artifact_id, Date.now(), readTaskRootIngressEvidence),
          ).toEqual({ state: "input_rejected", evidenceIDs: [rejected.artifactID] })
          expect(requireTask(taskID).activity_status).toBe("inactive")

          holdCancellation = true
          const postExtensionAnchor = currentTaskObservationAnchor(taskID)
          const b2: MissionAcceptanceCriterionInput = {
            ...b,
            criterion_id: "B2",
            observation_evidence_read_refs: ["ar_local_B2"],
            repair_action: { ...b.repair_action, target: "B2" },
          }
          await EngineService.resumeMissionTask({
            taskID,
            importer: { ...importer, toolCallID: "local-extension-resume-cancel" },
            toolPartID: "prt_local_extension_resume_cancel",
            reviewedTaskObservation: postExtensionAnchor,
            expectedAcceptanceLedgerArtifactID: revised.artifactID,
            acceptanceGap: materialize([reopened, b, b2], "local-resume-before-cancel", postExtensionAnchor),
            completeEvidenceLocators: [...locators.values()],
          })
          trace("await:cancellation")
          await awaitParticipant(cancellationStarted.promise)
          const preCancelLedger = readLatestTaskAcceptanceLedger(taskID)!
          const c: MissionAcceptanceCriterionInput = {
            ...b,
            criterion_id: "C",
            observation_evidence_read_refs: ["ar_local_C"],
            repair_action: { ...b.repair_action, target: "C" },
          }
          const cancelledRequest = {
            ...request,
            importer: { ...importer, toolCallID: "local-extension-driver-cancel" },
            toolPartID: "prt_local_extension_cancel",
            observedTaskAnchor: currentTaskObservationAnchor(taskID),
            expectedAcceptanceLedgerArtifactID: preCancelLedger.artifactID,
            acceptanceGap: materialize([reopened, b, b2, c], "local-extension-C", postExtensionAnchor),
          }
          const queued = await EngineService.extendMissionTaskAcceptance(cancelledRequest)
          expect(queued.application).toEqual({ kind: "pending" })
          const priorBoundary = EngineService.cancelTask(taskID, {
            origin: {
              actor: "user",
              source: "task.cancel",
              surface: "api",
              requestID: "local-extension-cleanup",
              reason: "Finish local protocol checker",
            },
          })
          trace("await:boundary")
          await priorBoundary
          trace("boundary:committed")
          expect(requireTask(taskID).activity_status).toBe("inactive")
          releaseCancellation.resolve()
          expect((await EngineService.extendMissionTaskAcceptance(cancelledRequest)).application).toMatchObject({
            kind: "inapplicable",
          })
          expect(readLatestTaskAcceptanceLedger(taskID)).toEqual(preCancelLedger)
          expect(
            projectTaskRootIngress(queued.ingress_artifact_id, Date.now(), readTaskRootIngressEvidence),
          ).toMatchObject({
            state: "terminal_inapplicable",
          })
          if (recoverLostActivation) {
            // Completed applications are immutable even if a later revision is unreadable.
            recordEngineArtifact({ taskID, kind: "task_acceptance_ledger", label: "incomplete", payload: { revision: 4 } })
            expect((await EngineService.extendMissionTaskAcceptance(request)).application).toEqual(replay.application)
            expect((await EngineService.extendMissionTaskAcceptance(competingInput)).application).toEqual({
              ...rejected.outcome.result, outcome_artifact_id: rejected.artifactID,
            })
          } else {
            cancellationStarted = Promise.withResolvers<void>()
            releaseCancellation = Promise.withResolvers<void>()
            const afterStop = currentTaskObservationAnchor(taskID)
            await EngineService.resumeMissionTask({
              taskID,
              importer: { ...importer, toolCallID: "local-resume-after-stop" },
              toolPartID: "prt_local_resume_after_stop",
              reviewedTaskObservation: afterStop,
              expectedAcceptanceLedgerArtifactID: preCancelLedger.artifactID,
              acceptanceGap: materialize([reopened, b, b2, c], "local-resume-after-stop", afterStop),
              completeEvidenceLocators: [...locators.values()],
            })
            await awaitParticipant(cancellationStarted.promise)
            expect(requireTask(taskID).activity_status).toBe("running")
            const old = await EngineService.extendMissionTaskAcceptance(cancelledRequest)
            expect([old.request_artifact_id, old.application]).toEqual([
              queued.request_artifact_id, { kind: "inapplicable", status: "running" },
            ])
          }
        } finally {
          trace("cleanup")
          clearInterval(diagnostic)
          releaseRepair.resolve()
          releaseCancellation.resolve()
          if (requireTask(taskID).activity_status === "running")
            await EngineService.cancelTask(taskID, {
              origin: {
                actor: "user",
                source: "task.cancel",
                surface: "api",
                requestID: "local-extension-finally",
                reason: "Clean local checker",
              },
            })
        }
      },
    })
  }, 60_000)
