import { withTaskArtifactPublication } from "@/task-artifact/store"
import z from "zod"
import { canonicalJSONValue } from "@/util/canonical-digest"
import {
  MissionAcceptanceExtensionRequestSchema,
  readMissionAcceptanceExtensionRequest,
  readMissionAcceptanceExtensionOutcome,
  requireAcceptanceScopeExtension,
} from "@/mission/acceptance-extension"
import {
  TaskObservationAnchorSchema,
  sameTaskObservationAnchor,
  type TaskObservationAnchor,
} from "@/engine/task-observation-schema"
import {
  assertCurrentTaskObservationAnchor,
  currentTaskObservationAnchor,
  currentTaskObservationAnchorInTransaction,
  taskWorkInTransaction,
} from "@/engine/task-observation"
import { EngineProtocol } from "@/engine/protocol"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Database, NotFoundError, eq } from "@/storage/db"
import { EngineTaskTable } from "@/engine/engine.sql"
import { taskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { insertEngineArtifact } from "@/engine/artifact"
import { appendTaskRewindClearedInTransaction } from "@/engine/rewind"
import { Event } from "@/engine/model"
import {
  dispatchPersistedTaskLoop,
  persistTaskRootMessageIngressInTransaction,
  persistMissionAcceptanceResumeIngressInTransaction,
  type DispatchTaskLoopResult,
} from "@/engine/task-root-ingress-delivery"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { SessionPromptState } from "@/session/prompt/state"
import { OrchestratorEventSchema } from "@/engine/orchestrator-event"
import { type TaskRow, projectTaskRowInTransaction, taskDeletedInTransaction } from "@/engine/store"
import { Identifier } from "@/id/id"
import {
  acceptanceGapEvidenceLocators,
  MissionAcceptanceGapSchema,
  renderMissionAcceptanceRepairMessage,
  type MissionAcceptanceGap,
} from "@/mission/acceptance-gap"
import {
  appendTaskAcceptanceLedgerRevisionInTransaction,
  currentTaskAcceptanceRepairInTransaction,
  readLatestTaskAcceptanceLedgerInTransaction,
  readTaskAcceptanceLedgerArtifact,
  MissionAcceptanceLedgerConflictError,
} from "@/mission/acceptance-ledger"
import { MissionTaskResumeReceiptSchema, readMissionTaskResumeReceipt } from "@/mission/acceptance-resume-receipt"
import { taskRootDirectory } from "@/engine/task-directory"
import {
  ArtifactReadLocatorSchema,
  artifactReadLocatorKey,
  CrossTaskArtifactSourceListSchema,
  type ArtifactReadLocator,
  type CrossTaskArtifactSource,
} from "@opencorvus-ai/plugin/artifact-catalog"
import {
  importsFromMappings,
  importsFromResolvedCrossTaskArtifactSources,
  listCrossTaskArtifactImportMappings,
  prepareCrossTaskArtifactSourceImports,
  persistPreparedCrossTaskArtifactImports,
  resolveCrossTaskArtifactSources,
  requireMissionTaskLineageAuthority,
  sameCrossTaskArtifactImportSet,
  type CrossTaskArtifactImporter,
} from "@/engine/cross-task-artifact-import"
import { MissionTaskResumeLifecycleConflictError, MissionTaskResumeEvidenceError } from "./contracts"
import { assertTaskRootSessionLineageInCurrentProject, buildTaskSessionMessageBundle } from "./message-input"

function assertMissionTaskResumeReceiptIdentity(
  existing: NonNullable<ReturnType<typeof readMissionTaskResumeReceipt>>,
  input: {
    importer: CrossTaskArtifactImporter
    toolPartID: string
    expectedAcceptanceLedgerArtifactID: string | null
    acceptanceGap: MissionAcceptanceGap
    artifactSources?: readonly CrossTaskArtifactSource[]
  },
) {
  const receipt = existing.receipt
  if (
    receipt.tool_call_id !== input.importer.toolCallID ||
    receipt.mission_id !== input.importer.missionID ||
    receipt.mission_session_id !== input.importer.sessionID ||
    receipt.panel_message_id !== input.importer.messageID ||
    receipt.tool_part_id !== input.toolPartID ||
    readTaskAcceptanceLedgerArtifact(receipt.task_id, receipt.acceptance_ledger_revision_artifact_id)
      .revision.previous_revision_artifact_id !== input.expectedAcceptanceLedgerArtifactID ||
    JSON.stringify(receipt.acceptance_gap) !== JSON.stringify(MissionAcceptanceGapSchema.parse(input.acceptanceGap)) ||
    canonicalJSONValue(receipt.artifact_sources ?? []) !== canonicalJSONValue(input.artifactSources ?? [])
  ) {
    throw new Error(`Mission acceptance-resume tool identity conflicts with receipt ${existing.artifactID}.`)
  }
}

function missionTaskResumeObservationConflict(input: { task: TaskRow; reviewed: TaskObservationAnchor }) {
  const currentObservation = currentTaskObservationAnchor(input.task.id)
  return new MissionTaskResumeLifecycleConflictError({
    message: `Task ${input.task.id} observed state changed (status=${input.task.activity_status}, settled=${currentObservation.settled}); re-query the Task and review its current idle state before resuming.`,
    taskID: input.task.id,
    reviewedTaskObservation: input.reviewed,
    currentTaskObservation: currentObservation,
    currentStatus: input.task.activity_status,
  })
}

export async function extendMissionTaskAcceptance(input: {
  taskID: string
  importer: CrossTaskArtifactImporter
  observedTaskAnchor: TaskObservationAnchor
  expectedAcceptanceLedgerArtifactID: string
  acceptanceGap: MissionAcceptanceGap
  completeEvidenceLocators: ArtifactReadLocator[]
  toolPartID: string
}) {
  const task = requireTaskInCurrentProject(input.taskID)
  await assertTaskRootSessionLineageInCurrentProject(task)
  requireMissionTaskLineageAuthority({
    sourceTaskID: task.id,
    projectID: Instance.project.id,
    importer: input.importer,
  })
  const gap = MissionAcceptanceGapSchema.parse(input.acceptanceGap)
  const observedAnchor = TaskObservationAnchorSchema.parse(input.observedTaskAnchor)
  const find = () =>
    Database.use((db) =>
      readMissionAcceptanceExtensionRequest(db, task.id, { toolCallID: input.importer.toolCallID }),
    )
  const response = (recorded: NonNullable<ReturnType<typeof find>>) => {
    const r = recorded.request
    if (
      r.mission_id !== input.importer.missionID ||
      r.mission_session_id !== input.importer.sessionID ||
      r.panel_message_id !== input.importer.messageID ||
      r.tool_part_id !== input.toolPartID ||
      r.expected_ledger_artifact_id !== input.expectedAcceptanceLedgerArtifactID ||
      canonicalJSONValue(r.observed_task_anchor) !== canonicalJSONValue(observedAnchor) ||
      canonicalJSONValue(r.acceptance_gap) !== canonicalJSONValue(gap)
    )
      throw new Error("Mission extension replay identity changed")
    const application = Database.transaction(db => {
      const ingressID = r.ingress_artifact_id
      const outcome = readMissionAcceptanceExtensionOutcome(db, task.id, ingressID)
      if (outcome) return { ...outcome.outcome.result, outcome_artifact_id: outcome.artifactID }

      // A later repair can run on the same Task after this ingress was stopped.
      const running = taskWorkInTransaction(db, task.id) === "unsettled"
      if (
        running &&
        !taskRootIngressDispositionInTransaction(db, { taskID: task.id, ingressID }) &&
        currentTaskAcceptanceRepairInTransaction(db, task.id)
      ) {
        return { kind: "pending" } as const
      }
      return { kind: "inapplicable", status: running ? "running" : "inactive" } as const
    })
    return { kind: "accepted" as const, request_artifact_id: recorded.artifactID, ...r, application }
  }
  const previousRequest = find()
  if (previousRequest) return response(previousRequest)
  const validate = (db: Database.TxOrDb) => {
    const current = assertCurrentTaskObservationAnchor(task.id, observedAnchor, "Mission acceptance extension")
    if (current.settled) {
      throw new Error("Mission extension requires a running Task repair wave, received settled idle Task")
    }
    const activeRepair = currentTaskAcceptanceRepairInTransaction(db, task.id)
    if (!activeRepair || activeRepair.artifactID !== input.expectedAcceptanceLedgerArtifactID) {
      const latest = activeRepair ?? readLatestTaskAcceptanceLedgerInTransaction(db, task.id)
      throw new MissionAcceptanceLedgerConflictError(
        task.id,
        input.expectedAcceptanceLedgerArtifactID,
        latest?.artifactID ?? null,
        "Mission extension requires the active repair wave's exact current ledger.",
      )
    }
    requireAcceptanceScopeExtension(activeRepair, gap)
  }
  Database.transaction(validate)
  const complete = new Set(input.completeEvidenceLocators.map(artifactReadLocatorKey))
  const unreadEvidenceLocators = acceptanceGapEvidenceLocators(gap).filter(
    (locator) => !complete.has(artifactReadLocatorKey(locator)),
  )
  if (unreadEvidenceLocators.length)
    throw new MissionTaskResumeEvidenceError({
      message: "Mission extension evidence requires complete reads from the observed Task state.",
      taskID: task.id,
      unreadEvidenceLocators,
    })
  const bundle = await buildTaskSessionMessageBundle(
    task,
    renderMissionAcceptanceRepairMessage(gap),
    "mission.acceptance_extension",
    "mission",
  )
  try {
    Session.persistMessageWithCommitInTransaction(bundle, () =>
      Database.use((db) => {
        validate(db)
        const now = Date.now()
        const ingressID = persistTaskRootMessageIngressInTransaction(db, {
          task,
          messageID: bundle.info.id,
          kind: "mission",
          now,
        })
        const request = MissionAcceptanceExtensionRequestSchema.parse({
          protocol: "mission-acceptance-extension-request",
          task_id: task.id,
          mission_id: input.importer.missionID,
          mission_session_id: input.importer.sessionID,
          panel_message_id: input.importer.messageID,
          tool_call_id: input.importer.toolCallID,
          tool_part_id: input.toolPartID,
          message_id: bundle.info.id,
          ingress_artifact_id: ingressID,
          observed_task_anchor: observedAnchor,
          expected_ledger_artifact_id: input.expectedAcceptanceLedgerArtifactID,
          acceptance_gap: gap,
          time_accepted: now,
        })
        insertEngineArtifact(db, {
          id: Identifier.deterministic(
            "artifact",
            `mission-acceptance-extension-request\0${task.id}\0${input.importer.toolCallID}`,
          ),
          taskID: task.id,
          kind: "mission_acceptance_extension_request",
          label: "accepted",
          payload: request,
          timeCreated: now,
        })
        EngineProtocol.emitInTransaction(
          Event.TaskMessageRecorded,
          {
            taskID: task.id,
            source: "mission.acceptance_extension",
            summary: "Mission acceptance extension requested",
            messageID: bundle.info.id,
          },
          { sessionID: input.importer.sessionID, source: "mission.acceptance_extension" },
        )
      }),
    )
  } catch (error) {
    const committed = find()
    if (committed) return response(committed)
    throw error
  }
  const recorded = find()!
  await dispatchPersistedTaskLoop(task.id, recorded.request.ingress_artifact_id)
  return response(recorded)
}

export async function resumeMissionTask(input: {
  taskID: string
  importer: CrossTaskArtifactImporter
  reviewedTaskObservation: TaskObservationAnchor
  expectedAcceptanceLedgerArtifactID: string | null
  acceptanceGap: MissionAcceptanceGap
  completeEvidenceLocators: ArtifactReadLocator[]
  toolPartID: string
  artifactSources?: readonly CrossTaskArtifactSource[]
}) {
  const artifactSources = CrossTaskArtifactSourceListSchema.parse(input.artifactSources ?? [])
  const reviewed = TaskObservationAnchorSchema.parse(input.reviewedTaskObservation)
  const acceptanceGap = MissionAcceptanceGapSchema.parse(input.acceptanceGap)
  if (!sameTaskObservationAnchor(acceptanceGap.reviewed_task_observation, reviewed)) {
    throw new Error(`Mission acceptance gap ${acceptanceGap.gap_id} does not bind the reviewed Task observation.`)
  }
  const evidenceLocators = z
    .array(ArtifactReadLocatorSchema)
    .min(1)
    .max(64)
    .parse(acceptanceGapEvidenceLocators(acceptanceGap))
  const task = requireTaskInCurrentProject(input.taskID)
  await assertTaskRootSessionLineageInCurrentProject(task)
  requireMissionTaskLineageAuthority({
    sourceTaskID: input.taskID,
    projectID: Instance.project.id,
    importer: input.importer,
  })
  const findReceipt = () => readMissionTaskResumeReceipt(input.taskID, { toolCallID: input.importer.toolCallID })
  const existing = findReceipt()
  if (existing) {
    assertMissionTaskResumeReceiptIdentity(existing, { ...input, acceptanceGap })
    return {
      kind: "resumed" as const,
      receipt_artifact_id: existing.artifactID,
      ...existing.receipt,
      wake_status: "accepted" as const,
    }
  }
  const currentObservation = currentTaskObservationAnchor(input.taskID)
  if (!currentObservation.settled || !sameTaskObservationAnchor(reviewed, currentObservation)) {
    throw missionTaskResumeObservationConflict({ task, reviewed })
  }

  const completeKeys = new Set(input.completeEvidenceLocators.map(artifactReadLocatorKey))
  const unreadEvidenceLocators = evidenceLocators.filter(
    (locator) => !completeKeys.has(artifactReadLocatorKey(locator)),
  )
  if (unreadEvidenceLocators.length > 0) {
    throw new MissionTaskResumeEvidenceError({
      message: `Task ${task.id} resume evidence must be completely read from this Task in the current Mission Turn.`,
      taskID: task.id,
      unreadEvidenceLocators,
    })
  }

  const resolvedSources = resolveCrossTaskArtifactSources({
    sources: artifactSources,
    projectID: Instance.project.id,
    importer: input.importer,
  })
  const priorMappings = listCrossTaskArtifactImportMappings(input.taskID)
  const requestedImports = importsFromResolvedCrossTaskArtifactSources(resolvedSources)
  const missingImports = resolvedSources.imports.filter(({ source_task_id, locator }) =>
    !priorMappings.some((mapping) =>
      sameCrossTaskArtifactImportSet([{ source_task_id, locator }], importsFromMappings([mapping])),
    ),
  )
  const now = Date.now()
  const acceptanceLedgerArtifactID = Identifier.deterministic(
    "artifact",
    `mission-acceptance-ledger-v1\0${input.taskID}\0${input.importer.toolCallID}`,
  )
  const bundle = await buildTaskSessionMessageBundle(
    task,
    [
      renderMissionAcceptanceRepairMessage(acceptanceGap),
      ...(artifactSources.length
        ? ["", "Explicit additional Artifact sources (flat delivery):", JSON.stringify(artifactSources)]
        : []),
    ].join("\n"),
    "mission.acceptance_resume",
    "mission",
  )
  const event = OrchestratorEventSchema.parse({
    missionAcceptanceResume: {
      missionID: input.importer.missionID,
      missionSessionID: input.importer.sessionID,
      messageID: bundle.info.id,
      panelMessageID: input.importer.messageID,
      toolCallID: input.importer.toolCallID,
      toolPartID: input.toolPartID,
      reviewedTaskObservation: reviewed,
      acceptanceLedgerRevisionArtifactID: acceptanceLedgerArtifactID,
      acceptanceGap,
    },
  })
  const durableReceipt = await SessionPromptState.runTaskRootIngress({
    rootSessionID: task.session_id!,
    wakeID: `mission-acceptance-resume:${input.importer.toolCallID}`,
    run: async () => {
      const committed = findReceipt()
      if (committed) return committed
      return withTaskArtifactPublication(
        missingImports.length ? [{ projectDirectory: taskRootDirectory(task), taskID: task.id }] : [],
        async () => {
          // Keep publication and its receipt under one lease.
          const preparedImports = await prepareCrossTaskArtifactSourceImports({
            resolved: { imports: missingImports, authorities: resolvedSources.authorities },
            projectID: Instance.project.id,
            targetProjectDirectory: taskRootDirectory(task),
            targetTaskID: input.taskID,
            importer: input.importer,
          })
          Session.persistMessageWithCommitInTransaction(bundle, () => {
            Database.use((db) => {
              const participant = MessageStore.info({ sessionID: bundle.info.sessionID, messageID: bundle.info.id })
              if (participant.role !== "user" || participant.author !== "mission") {
                throw new Error(`Mission acceptance-resume message ${participant.id} has invalid persisted participant.`)
              }
              const persisted = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, input.taskID)).get()
              if (!persisted || taskDeletedInTransaction(db, input.taskID)) {
                throw new NotFoundError({ message: `Task not found: ${input.taskID}` })
              }
              const current = projectTaskRowInTransaction(db, persisted)
              const transactionObservation = currentTaskObservationAnchorInTransaction(db, input.taskID)
              if (!transactionObservation.settled || !sameTaskObservationAnchor(reviewed, transactionObservation)) {
                throw missionTaskResumeObservationConflict({ task: current, reviewed })
              }
              persistPreparedCrossTaskArtifactImports(db, {
                targetTaskID: input.taskID,
                prepared: preparedImports.imports,
                authorities: preparedImports.authorities,
                timeCreated: now,
              })
              const artifactImports = listCrossTaskArtifactImportMappings(input.taskID).filter((mapping) =>
                requestedImports.some((source) => sameCrossTaskArtifactImportSet([source], importsFromMappings([mapping]))),
              )
              if (!sameCrossTaskArtifactImportSet(importsFromMappings(artifactImports), requestedImports)) {
                throw new Error(`Task ${input.taskID} resume did not persist its exact requested Artifact imports.`)
              }
              appendTaskRewindClearedInTransaction(input.taskID, now, "mission.acceptance_resume")
              appendTaskAcceptanceLedgerRevisionInTransaction({
                db,
                taskID: input.taskID,
                artifactID: acceptanceLedgerArtifactID,
                expectedPreviousArtifactID: input.expectedAcceptanceLedgerArtifactID,
                gap: acceptanceGap,
                now,
              })
              const ingressArtifactID = persistMissionAcceptanceResumeIngressInTransaction(db, {
                task: current,
                event,
                now,
              })
              EngineProtocol.emitInTransaction(
                Event.TaskMessageRecorded,
                {
                  taskID: input.taskID,
                  source: "mission.acceptance_resume",
                  summary: "Mission acceptance repair message recorded",
                  messageID: bundle.info.id,
                },
                { sessionID: input.importer.sessionID, source: "mission.acceptance_resume" },
              )
              const receipt = MissionTaskResumeReceiptSchema.parse({
                protocol: "mission-acceptance-resume-receipt",
                task_id: input.taskID,
                mission_id: input.importer.missionID,
                mission_session_id: input.importer.sessionID,
                panel_message_id: input.importer.messageID,
                tool_call_id: input.importer.toolCallID,
                tool_part_id: input.toolPartID,
                message_id: bundle.info.id,
                wake_id: bundle.info.id,
                ingress_artifact_id: ingressArtifactID,
                acceptance_ledger_revision_artifact_id: acceptanceLedgerArtifactID,
                prior_task_observation: reviewed,
                acceptance_gap: acceptanceGap,
                artifact_sources: artifactSources,
                artifact_imports: artifactImports,
                time_accepted: now,
              })
              insertEngineArtifact(db, {
                taskID: input.taskID,
                kind: "mission_acceptance_resume_receipt",
                label: "accepted",
                payload: receipt,
                timeCreated: now,
              })
            })
          })
          const recorded = findReceipt()
          if (!recorded) throw new Error("Mission acceptance-resume transaction committed without a receipt.")
          return recorded
        },
      )
    },
  })
  assertMissionTaskResumeReceiptIdentity(durableReceipt, { ...input, acceptanceGap })
  const wakeStatus: DispatchTaskLoopResult = await dispatchPersistedTaskLoop(
    input.taskID,
    durableReceipt.receipt.ingress_artifact_id,
  )
  return {
    kind: "resumed" as const,
    receipt_artifact_id: durableReceipt.artifactID,
    ...durableReceipt.receipt,
    wake_status: wakeStatus,
  }
}
