import { runWithIndependentProjectIdentity } from "@/project/independent-project-identity"
/**
 * Orchestrator tools — AI SDK tool() definitions wrapping existing services.
 *
 * Created per-task via createExactOrchestratorTool({ taskID, toolID, ... }).
 * The taskID is captured in the closure — no global registry needed.
 */
import { isDeepStrictEqual } from "node:util"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { assertProjectedWorkerContinuationCompatible } from "@/agent/projected-worker-identity"
import { requirePromptAttachments } from "@/agent/prompt-projection"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { createDispatchRecovery, type DispatchTraversal } from "@/engine/abandoned-dispatch"
import { EngineConfig } from "@/engine/config"
import { TASK_CONTROL_HEARTBEAT_MS } from "@/engine/task-control-driver"
import { reconcileSettledDispatchDelivery, reconcileTerminalAgentLifecycleDelivery } from "@/engine/task-root-ingress-delivery"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { assertTaskEvidenceLocators } from "@/engine/evidence-locator"
import { isHostRuntimeContextPart } from "@/session/runtime-context-part"
import { findAgentCoordinationAction, findAgentCoordinationRequest } from "@/engine/agent-coordination"
import {
  claimDispatchLineage,
  TaskDispatchCapacityError,
  createDispatchLineageOrigin,
  holdDispatchAdmission,
  releaseDispatchAdmissionOnError,
  resolveDispatchContinuationSourceID,
  findDispatchLineageByArtifactID,
  findDispatchLineageByDispatchID,
  findDispatchLineageByToolExecution,
  findDispatchLineageByCollectionMember,
  listDispatchLineage,
  recordDispatchLineage,
} from "@/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID, settleDispatchPreparationFailure } from "@/engine/dispatch-settlement"
import { ControlLeaseFenceLostError } from "@/engine/control-lease"
import { cancellationReasonText, isExecutionCancellationError, isTaskWideCancellationReason } from "@/session/prompt/cancellation"
import { requireTask } from "@/engine/store"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Identifier } from "@/id/id"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Session } from "@/session"
import { and, Database, eq } from "@/storage/db"
import { MessageTable, PartTable, ToolPartRequestTable } from "@/session/session.sql"
import { Log } from "@/util/log"
import z from "zod"
import { type EvidenceLocator } from "@opencorvus-ai/plugin/artifact-catalog"
import { createDispatchAgentTool, type OpenDispatchAgentLineage } from "./dispatch-agent-tool"
import { DispatchOutcome, DispatchOutcomeSchema } from "@/agent/dispatch-outcome"
import {
  assertTaskRootSessionLineageForConfig,
  requireTaskOrchestratorToolExecutionContext,
} from "./tool-execution-context"
import { sameSelectedWorkflowBinding } from "@/engine/workflow-binding"
import { currentTaskAcceptanceRepair, openAcceptanceCriteria } from "@/mission/acceptance-ledger"
import type { MissionAcceptanceOpenCriterion } from "@/mission/acceptance-gap"
import {
  acceptanceRepairEvidenceLocators,
  DispatchTurnSchema,
  controlTextSHA256,
  type AcceptanceRepairDispatch,
} from "./dispatch-turn-projection"
import { waitForDispatchClaimChange, resolveDispatchReplay, commitAcceptedDispatchLineage } from "./dispatch-replay"
import {
  requireAgentCoordinationRedispatchBindingForRequest,
  requireAgentCoordinationWorkerWorkScope,
} from "./coordination-actions"
import { taskAuthorityAnchor } from "./stage-authority"

export type AfterDispatchLineageClaim =
  | ((input: {
      lineage: ReturnType<typeof claimDispatchLineage>["lineage"]
      turn: z.infer<typeof DispatchTurnSchema>
      projectedAgent: PromptProfileResolver.ResolvedProjectedAgent
      workScope: Parameters<OpenDispatchAgentLineage>[0]["workScope"]
    }) => void | Promise<void>)
  | undefined

export function createDispatchMaterializer(options: {
  input: {
    taskID: string
    agentSessionID: string
    dispatchAgents: readonly PromptProfileResolver.ResolvedProjectedAgent[]
    signal?: AbortSignal
  }
  taskProjectDirectory: string
  internalTool: Parameters<typeof createDispatchAgentTool>[0]["adapterTool"]
  log: ReturnType<typeof Log.create>
  afterClaim: () => AfterDispatchLineageClaim
}) {
  const { input, taskProjectDirectory, internalTool, log } = options
  const { taskID } = input
  // The active Task scan can itself be awaiting this Tool. A scan hint alone
  // would coalesce behind it. Advance the same paged abandonment reconciler
  // while blocked, outside the writer and before taking a preparation lease.
  const cursors = new Map<string, DispatchTraversal>()
  const recover = createDispatchRecovery({
    cursors: () => cursors,
    log,
    ownerOccurrenceID: currentRuntimeOccurrenceID,
    reconcileSettledDispatchDelivery,
    reconcileTerminalAgentLifecycleDelivery,
    deliverReadyCollection: reconcileSettledDispatchDelivery,
  })
  let nextRecoveryAt = 0
  const recoverWhileSaturated = async () => {
    if (Date.now() < nextRecoveryAt) return
    nextRecoveryAt = Infinity
    try {
      const page = await recover(taskID)
      nextRecoveryAt = page.hasMore ? 0 : Date.now() + TASK_CONTROL_HEARTBEAT_MS
    } finally {
      if (nextRecoveryAt === Infinity) nextRecoveryAt = 0
    }
  }
  let dispatchAgentToolCache: ReturnType<typeof createDispatchAgentTool> | undefined
  const materializeDispatchAgentTool = () => {
    if (dispatchAgentToolCache) return dispatchAgentToolCache
    const activeAcceptanceRepair = currentTaskAcceptanceRepair(taskID)
    const dispatchAgentTool = createDispatchAgentTool({
      taskID,
      projectedAgents: input.dispatchAgents,
      adapterTool: internalTool,
      signal: input.signal,
      ...(activeAcceptanceRepair ? { acceptanceRepair: activeAcceptanceRepair } : {}),
      runDetached: (run) =>
        runWithInitializedIndependentProject({
          directory: taskProjectDirectory,
          fn: run,
        }),
      runDetachedRecovery: (run) =>
        runWithIndependentProjectIdentity({
          directory: taskProjectDirectory,
          fn: run,
        }),
      runInWorktree: async ({
        taskID: worktreeTaskID,
        sessionID,
        existingSessionID,
        targetAgentID,
        dispatchID,
        run,
      }) => {
        const { Worktree } = await import("@/worktree")
        const { Instance } = await import("@/project/instance")
        if (existingSessionID) {
          const session = await Session.get(existingSessionID)
          log.info("dispatch_agent reused isolated worktree", {
            taskID: worktreeTaskID,
            targetAgentID,
            dispatchID,
            sessionID: existingSessionID,
            directory: session.directory,
          })
          return await Instance.provide({ directory: session.directory, fn: run })
        }
        const workspace = await Worktree.create({
          name: `dispatch-${dispatchID.slice(-12)}`,
          taskID: worktreeTaskID,
          sessionID,
        })
        Worktree.assertReady(workspace)
        log.info("dispatch_agent created isolated worktree", {
          taskID: worktreeTaskID,
          targetAgentID,
          dispatchID,
          directory: workspace.directory,
          branch: workspace.branch,
        })
        return await Instance.provide({ directory: workspace.directory, fn: run })
      },
      openLineage: (async ({
        taskID: ownershipTaskID,
        targetAgentID,
        projectedAgent,
        workScope,
        deliverySliceRevisionIDs,
        workflowBinding,
        workflowNodeID,
        coordinationActionID,
        continuationDispatchID,
        signal,
        toolOptions,
        adapterInput,
        continuationGuidance,
        evidenceLocators,
        acceptanceRepair,
      }) => {
        const toolExecution = await requireTaskOrchestratorToolExecutionContext(toolOptions, "dispatch_agent", {
          taskID: ownershipTaskID,
          agentSessionID: input.agentSessionID,
        })
        const collectionMember = toolExecution.collectionMember
        if (toolExecution.visibleToolName === "dispatch_agents" && !collectionMember) {
          throw new Error("dispatch_agent collection execution is missing its exact member index and count")
        }
        if (toolExecution.visibleToolName === "dispatch_agent" && collectionMember) {
          throw new Error("direct dispatch_agent execution cannot carry collection member identity")
        }
        if (toolExecution.visibleToolName !== "dispatch_agent" && toolExecution.visibleToolName !== "dispatch_agents") {
          throw new Error(`dispatch_agent cannot execute under visible Tool ${toolExecution.visibleToolName}`)
        }
        const replayLineage = collectionMember
          ? findDispatchLineageByCollectionMember({
              taskID: ownershipTaskID,
              toolPartID: toolExecution.toolPartID,
              toolCallID: toolExecution.toolCallID,
              memberIndex: collectionMember.index,
              memberCount: collectionMember.count,
            })
          : findDispatchLineageByToolExecution({
              taskID: ownershipTaskID,
              toolPartID: toolExecution.toolPartID,
              toolCallID: toolExecution.toolCallID,
            })
        if (replayLineage) {
          if (
            replayLineage.payload.target_agent_id !== targetAgentID ||
            !isDeepStrictEqual(replayLineage.payload.work_scope, workScope) ||
            (adapterInput !== undefined && !isDeepStrictEqual(replayLineage.payload.adapter_input, adapterInput))
          ) {
            throw new Error(
              `dispatch_agent exact tool occurrence ${toolExecution.toolPartID}/${toolExecution.toolCallID} input drift`,
            )
          }
          const replay = resolveDispatchReplay(replayLineage)
          if (replay) return replay
        }
        signal?.throwIfAborted()
        let coordinationBinding: ReturnType<typeof requireAgentCoordinationRedispatchBindingForRequest> | undefined
        let coordinationSourceSessionID: string | undefined
        let sourceDispatchLineageArtifactID: string | undefined
        let exactWorkflowBinding = workflowBinding
        let exactWorkflowNodeID = workflowNodeID
        let exactWorkflowOccurrenceID: string | undefined
        let exactDeliverySliceRevisionIDs = deliverySliceRevisionIDs
        let existingSessionID: string | undefined
        let preparedSessionID: string | undefined
        let preparedUseWorktree: boolean | undefined
        let exactAdapterInput = { ...adapterInput }
        if (coordinationActionID) {
          const action = findAgentCoordinationAction({ taskID: ownershipTaskID, actionID: coordinationActionID })
          if (!action) throw new Error(`dispatch_agent coordination action ${coordinationActionID} does not exist`)
          if (action.payload.action !== "redispatch_worker" || action.payload.status !== "pending") {
            throw new Error(
              `dispatch_agent coordination action ${coordinationActionID} is ${action.payload.action}/${action.payload.status}, not pending redispatch_worker`,
            )
          }
          const request = findAgentCoordinationRequest({
            taskID: ownershipTaskID,
            requestID: action.payload.request_id,
          })
          if (!request) throw new Error(`dispatch_agent coordination action ${coordinationActionID} has no request`)
          coordinationSourceSessionID = request.payload.session_id
          coordinationBinding = requireAgentCoordinationRedispatchBindingForRequest({
            taskID: ownershipTaskID,
            request,
          })
          const expectedScope = requireAgentCoordinationWorkerWorkScope({ request, binding: coordinationBinding })
          assertProjectedWorkerContinuationCompatible({
            previous: coordinationBinding.identity,
            current: projectedAgent.identity,
            subject: `dispatch_agent coordination action ${coordinationActionID}`,
          })
          if (expectedScope.kind !== workScope.kind) {
            throw new Error(`dispatch_agent coordination action ${coordinationActionID} work scope does not match`)
          }
          const sourceLineage = findDispatchLineageByArtifactID({
            taskID: ownershipTaskID,
            artifactID: coordinationBinding.sourceDispatchLineageID,
          })
          if (
            !sourceLineage ||
            sourceLineage.dispatchID !== coordinationBinding.sourceDispatchID ||
            sourceLineage.payload.child_session_id !== request.payload.session_id ||
            sourceLineage.payload.workflow_node_id !== coordinationBinding.workflowNodeID ||
            sourceLineage.payload.workflow_occurrence_id !== coordinationBinding.workflowOccurrenceID ||
            !sameSelectedWorkflowBinding(sourceLineage.payload.workflow_binding, coordinationBinding.workflowBinding) ||
            JSON.stringify(sourceLineage.payload.delivery_slice_revision_ids) !==
              JSON.stringify(coordinationBinding.deliverySliceRevisionIDs)
          ) {
            throw new Error(
              `dispatch_agent coordination action ${coordinationActionID} source workflow occurrence does not match its immutable lineage binding`,
            )
          }
          exactWorkflowBinding = coordinationBinding.workflowBinding
          exactWorkflowNodeID = coordinationBinding.workflowNodeID
          exactWorkflowOccurrenceID = coordinationBinding.workflowOccurrenceID
          exactDeliverySliceRevisionIDs = coordinationBinding.deliverySliceRevisionIDs
          exactAdapterInput = { ...sourceLineage.payload.adapter_input }
          existingSessionID = coordinationSourceSessionID
          sourceDispatchLineageArtifactID = sourceLineage.artifactID
        } else if (continuationDispatchID) {
          const sourceLineage = findDispatchLineageByDispatchID({
            taskID: ownershipTaskID,
            dispatchID: continuationDispatchID,
          })
          if (!sourceLineage) {
            // Name the exact continuable dispatches. Without them the caller can
            // only guess at an opaque identity it has already mistranscribed
            // once, and every retry repeats the same failure.
            const continuable = listDispatchLineage(ownershipTaskID)
              .filter((row) => row.payload.target_agent_id === targetAgentID)
              .filter((row) => {
                const latest = WorkerTurnDescriptor.latestForSession(row.payload.child_session_id)?.payload.dispatchTurn
                return !latest || latest.current_dispatch_id === row.dispatchID
              })
              .map((row) => row.dispatchID)
            throw new Error(
              `dispatch_agent continuation source ${continuationDispatchID} does not name a dispatch_id in Task ${ownershipTaskID}; a dispatch_lineage Artifact ID is a different identity. ` +
                (continuable.length
                  ? `Exact continuable dispatch identities for ${targetAgentID}: ${continuable.join(", ")}.`
                  : `Task ${ownershipTaskID} has no prior dispatch of ${targetAgentID} to continue; dispatch an initial Turn instead.`),
            )
          }
          assertProjectedWorkerContinuationCompatible({
            previous: sourceLineage.payload.projected_worker_identity,
            current: projectedAgent.identity,
            subject: `dispatch_agent continuation source ${continuationDispatchID}`,
          })
          if (JSON.stringify(sourceLineage.payload.work_scope) !== JSON.stringify(workScope)) {
            throw new Error(`dispatch_agent continuation source ${continuationDispatchID} work scope does not match`)
          }
          exactWorkflowBinding = sourceLineage.payload.workflow_binding
          exactWorkflowNodeID = sourceLineage.payload.workflow_node_id
          exactWorkflowOccurrenceID = sourceLineage.payload.workflow_occurrence_id
          exactDeliverySliceRevisionIDs = sourceLineage.payload.delivery_slice_revision_ids
          const sourceSessionID = sourceLineage.payload.child_session_id
          const latestTurn = WorkerTurnDescriptor.latestForSession(sourceSessionID)?.payload.dispatchTurn
          if (latestTurn) {
            existingSessionID = sourceSessionID
          } else {
            const settlement = findDispatchSettlementByDispatchID({
              taskID: ownershipTaskID,
              dispatchID: sourceLineage.dispatchID,
            })
            if (
              settlement?.payload.outcome.kind !== "infrastructure_failure" ||
              settlement.payload.outcome.session_id
            ) {
              throw new Error(
                `Dispatch ${sourceLineage.dispatchID} has no accepted worker or settled preparation failure`,
              )
            }
            const initial = findDispatchLineageByDispatchID({
              taskID: ownershipTaskID,
              dispatchID: sourceLineage.payload.workflow_occurrence_id,
            })
            if (!initial) throw new Error(`Dispatch ${sourceLineage.dispatchID} has no initial placement authority`)
            const request = Database.use((db) =>
              db
                .select()
                .from(ToolPartRequestTable)
                .where(eq(ToolPartRequestTable.id, initial.payload.tool_part_id))
                .get(),
            )
            const outer = request?.data.input as
              | {
                  dispatch?: { turn?: { kind?: string; use_worktree?: boolean } }
                  dispatches?: Array<{ dispatch?: { turn?: { kind?: string; use_worktree?: boolean } } }>
                }
              | undefined
            const original =
              initial.payload.tool_name === "dispatch_agents"
                ? outer?.dispatches?.[initial.payload.collection_member_index!]?.dispatch
                : outer?.dispatch
            if (original?.turn?.kind !== "initial")
              throw new Error(`Dispatch ${initial.dispatchID} has no initial Tool placement input`)
            preparedSessionID = sourceSessionID
            preparedUseWorktree = original.turn.use_worktree ?? false
          }
          exactAdapterInput = { ...sourceLineage.payload.adapter_input }
          sourceDispatchLineageArtifactID = sourceLineage.artifactID
        } else if (!exactWorkflowBinding || exactWorkflowNodeID === undefined) {
          throw new Error(`dispatch_agent ${targetAgentID} initial dispatch has no workflow binding`)
        }
        // Resolve the successor's complete explicit input only after proving
        // the predecessor authority. Historical input stays immutable; the new
        // lineage is the sole input authority for execution and recovery.
        if (adapterInput !== undefined) {
          exactAdapterInput = DispatchAdapterContractRegistry.modelFacingInputSchema(
            projectedAgent.identity.dispatchAdapterID,
          ).parse(adapterInput)
          exactDeliverySliceRevisionIDs = DispatchAdapterContractRegistry.deliverySliceRevisionIDs(
            projectedAgent.identity.dispatchAdapterID,
            exactAdapterInput,
          )
        }
        const sourceDispatchID = resolveDispatchContinuationSourceID({
          continuationDispatchID,
          coordinationSourceDispatchID: coordinationBinding?.sourceDispatchID,
        })
        let canonicalAcceptanceRepair: AcceptanceRepairDispatch | undefined
        let acceptanceEvidenceLocators: EvidenceLocator[] = []
        if (activeAcceptanceRepair) {
          if (!acceptanceRepair || (existingSessionID && !sourceDispatchLineageArtifactID)) {
            throw new Error(
              `Acceptance gap ${activeAcceptanceRepair.revision.gap.gap_id} requires the current acceptance obligation and exact dispatch authority.`,
            )
          }
          if (!exactWorkflowBinding) throw new Error("Acceptance repair dispatch requires an exact workflow subject.")
          if (
            acceptanceRepair.gap_id !== activeAcceptanceRepair.revision.gap.gap_id ||
            acceptanceRepair.ledger_revision_artifact_id !== activeAcceptanceRepair.artifactID ||
            acceptanceRepair.ledger_revision !== activeAcceptanceRepair.ledgerRevision
          ) {
            throw new Error(
              `dispatch_agent acceptance-repair authority does not match the current Task ledger revision.`,
            )
          }
          const criteria = new Map(
            openAcceptanceCriteria(activeAcceptanceRepair.revision.gap).map((criterion) => [
              criterion.criterion_id,
              criterion,
            ]),
          )
          const selectedCriteria: MissionAcceptanceOpenCriterion[] = []
          for (const criterionID of acceptanceRepair.criterion_ids) {
            const criterion = criteria.get(criterionID)
            if (!criterion) {
              throw new Error(`Acceptance gap ${acceptanceRepair.gap_id} has no open criterion ${criterionID}.`)
            }
            selectedCriteria.push(criterion)
          }
          canonicalAcceptanceRepair = {
            gap_id: acceptanceRepair.gap_id,
            ledger_revision_artifact_id: acceptanceRepair.ledger_revision_artifact_id,
            ledger_revision: acceptanceRepair.ledger_revision,
            criteria: selectedCriteria,
            checkpoint_required: true,
          }
          acceptanceEvidenceLocators = acceptanceRepairEvidenceLocators(canonicalAcceptanceRepair)
        } else if (acceptanceRepair) {
          throw new Error(`dispatch_agent supplied acceptance-repair authority without an active Task acceptance gap.`)
        }
        const origin = createDispatchLineageOrigin({
          taskID: ownershipTaskID,
          orchestratorSessionID: toolExecution.orchestratorSessionID,
          orchestratorMessageID: toolExecution.orchestratorMessageID,
          toolCallID: toolExecution.toolCallID,
          toolPartID: toolExecution.toolPartID,
          toolName: toolExecution.visibleToolName as "dispatch_agent" | "dispatch_agents",
          ...(collectionMember
            ? {
                collectionMemberIndex: collectionMember.index,
                collectionMemberCount: collectionMember.count,
              }
            : {}),
          targetAgentID,
          projectedWorkerIdentity: projectedAgent.identity,
          workScope,
          deliverySliceRevisionIDs: exactDeliverySliceRevisionIDs,
          workflowBinding: exactWorkflowBinding,
          workflowNodeID: exactWorkflowNodeID,
          ...(exactWorkflowOccurrenceID ? { workflowOccurrenceID: exactWorkflowOccurrenceID } : {}),
          ...(coordinationActionID ? { coordinationActionID } : {}),
          ...(sourceDispatchID ? { continuationOfDispatchID: sourceDispatchID } : {}),
          adapterInput: exactAdapterInput,
        })
        const task = await assertTaskRootSessionLineageForConfig(requireTask(ownershipTaskID))
        if (Object.hasOwn(exactAdapterInput, "attachment_refs")) {
          requirePromptAttachments(
            task.attachments ?? undefined,
            z.array(z.string().min(1)).parse(exactAdapterInput.attachment_refs),
          )
        }
        const authority = await taskAuthorityAnchor({ task, existingSessionID })
        const selectedEvidence = [
          ...new Map(
            [...acceptanceEvidenceLocators, ...(evidenceLocators ?? [])].map((locator) => [
              JSON.stringify(locator),
              locator,
            ]),
          ).values(),
        ]
        const exactEvidenceLocators = await assertTaskEvidenceLocators({
          taskID: ownershipTaskID,
          evidenceLocators: selectedEvidence,
        })
        const turn = DispatchTurnSchema.parse(
          existingSessionID
            ? {
                kind: "continuation",
                current_dispatch_id: origin.dispatchID,
                source_dispatch_id: sourceDispatchID,
                child_session_id: existingSessionID,
                workflow_binding: origin.workflowBinding,
                workflow_node_id: origin.workflowNodeID,
                workflow_occurrence_id: origin.workflowOccurrenceID,
                delivery_slice_revision_ids: origin.deliverySliceRevisionIDs ?? [],
                evidence_locators: exactEvidenceLocators,
                task_authority: authority,
                ...(canonicalAcceptanceRepair ? { acceptance_repair: canonicalAcceptanceRepair } : {}),
              }
            : {
                kind: "initial",
                current_dispatch_id: origin.dispatchID,
                ...(preparedSessionID
                  ? { preparation_recovery: { source_dispatch_id: sourceDispatchID, guidance: continuationGuidance } }
                  : {}),
                workflow_binding: origin.workflowBinding,
                workflow_node_id: origin.workflowNodeID,
                workflow_occurrence_id: origin.workflowOccurrenceID,
                delivery_slice_revision_ids: origin.deliverySliceRevisionIDs ?? [],
                evidence_locators: exactEvidenceLocators,
                task_authority: authority,
                ...(canonicalAcceptanceRepair
                  ? { acceptance_repair: { ...canonicalAcceptanceRepair, checkpoint_required: false } }
                  : {}),
              },
        )
        const claimedSessionID =
          existingSessionID ??
          preparedSessionID ??
          Identifier.deterministic("session", `dispatch-worker-session\0${origin.dispatchID}`)
        let recordedLineage: ReturnType<typeof recordDispatchLineage> | undefined
        let admission: ReturnType<typeof claimDispatchLineage>["admission"]
        let admissionHold: ReturnType<typeof holdDispatchAdmission> | undefined
        let admissionClosed = false
        const closeAdmissionHold = () => {
          if (admissionClosed) return
          admissionClosed = true
          admissionHold?.[Symbol.dispose]()
        }
        const settlePreparationFailure = (outcome: z.infer<typeof DispatchOutcomeSchema>) => {
          const settled = settleDispatchPreparationFailure(recordedLineage!, admission!, outcome)
          closeAdmissionHold()
          return settled
        }
        const failPreparation = (error: unknown) => settlePreparationFailure(
          DispatchOutcome.infrastructureFailure({
            operation: "prepare-dispatch-admission",
            message: error instanceof Error ? error.message : String(error),
            errorName: error instanceof Error ? error.name : undefined,
            recoveryAuthority: {
              occurrence_status: "occurrence_committed",
              dispatch_id: origin.dispatchID,
              dispatch_lineage_id: recordedLineage!.artifactID,
            },
          }),
        )
        const releaseAdmission = () => {
          if (admissionClosed) return
          try {
            // A Tool-local abort has no Task stop wave to retire its claim.
            // Only the fenced owner may settle an unaccepted preparation.
            if (
              signal?.aborted && !isTaskWideCancellationReason(signal.reason) &&
              !admissionHold?.signal.aborted &&
              !WorkerTurnDescriptor.findForDispatch({ sessionID: claimedSessionID, dispatchID: origin.dispatchID })
            ) {
              failPreparation(new DOMException(cancellationReasonText(signal.reason), "AbortError"))
            }
          } finally {
            if (!admissionClosed) {
              closeAdmissionHold()
              releaseDispatchAdmissionOnError(admission!)
            }
          }
        }
        let waitMilliseconds = 10
        const waitForChange = async () => {
          await waitForDispatchClaimChange(signal, waitMilliseconds)
          waitMilliseconds = Math.min(waitMilliseconds * 2, 250)
        }
        for (;;) {
          signal?.throwIfAborted()
          const project = await EngineConfig.get()
          signal?.throwIfAborted()
          let claim: ReturnType<typeof claimDispatchLineage>
          try {
            claim = claimDispatchLineage({ origin, childSessionID: claimedSessionID }, project)
          } catch (error) {
            if (!(error instanceof TaskDispatchCapacityError)) throw error
            await waitForChange()
            signal?.throwIfAborted()
            await recoverWhileSaturated()
            continue
          }
          recordedLineage = claim.lineage
          if (claim.admission) {
            admission = claim.admission
            admissionHold = holdDispatchAdmission(admission)
            try {
              await options.afterClaim()?.({
                lineage: claim.lineage,
                turn,
                projectedAgent,
                workScope,
              })
              signal?.throwIfAborted()
              const replay = resolveDispatchReplay(claim.lineage, admission)
              if (replay) {
                closeAdmissionHold()
                return replay
              }
            } catch (error) {
              try {
                if (isExecutionCancellationError(error) || error instanceof ControlLeaseFenceLostError) throw error
                signal?.throwIfAborted()
                admissionHold.signal.throwIfAborted()
                failPreparation(error)
              } finally {
                releaseAdmission()
              }
              throw error
            }
            break
          }
          const replay = resolveDispatchReplay(claim.lineage)
          if (replay) return replay
          await waitForChange()
        }
        if (!admission || !admissionHold || !recordedLineage) {
          throw new Error(`dispatch_agent ${targetAgentID} failed to acquire its exact admission owner`)
        }
        const observeSession = (sessionID: string) => {
          if (recordedLineage && recordedLineage.payload.child_session_id !== sessionID) {
            throw new Error(
              `dispatch_agent ${targetAgentID} already recorded session ${recordedLineage.payload.child_session_id}, not ${sessionID}`,
            )
          }
        }
        return {
          dispatchID: origin.dispatchID,
          deliverySliceRevisionIDs: [...(origin.deliverySliceRevisionIDs ?? [])],
          existingSessionID,
          ...(existingSessionID ? {} : { newSessionID: claimedSessionID }),
          ...(preparedUseWorktree !== undefined ? { preparedUseWorktree } : {}),
          ...(collectionMember ? { frontierWriteMemberCount: collectionMember.writeCount } : {}),
          ...(collectionMember?.member && collectionMember?.roster
            ? {
                teamCharter: Object.freeze({
                  member: collectionMember.member,
                  roster: collectionMember.roster,
                  joinMode: collectionMember.joinMode ?? "all",
                  ownershipOverlaps: collectionMember.ownershipOverlaps ?? [],
                }),
              }
            : {}),
          turn,
          adapterInput: Object.freeze({ ...exactAdapterInput }),
          signal: admissionHold.signal,
          ...(existingSessionID ? { continuationGuidance } : {}),
          observeSession,
          settlePreparationFailure,
          commitSession(sessionID: string, descriptor: WorkerTurnDescriptor.Info) {
            observeSession(sessionID)
            const persistedDescriptor = WorkerTurnDescriptor.get({ id: descriptor.id, sessionID })
            if (!persistedDescriptor) {
              throw new Error(
                `dispatch_agent ${targetAgentID} cannot commit Session ${sessionID} without its exact durable Turn descriptor`,
              )
            }
            if (
              persistedDescriptor.id !== descriptor.id ||
              persistedDescriptor.sessionID !== descriptor.sessionID ||
              persistedDescriptor.hash !== descriptor.hash
            ) {
              throw new Error(
                `dispatch_agent ${targetAgentID} Session ${sessionID} durable Turn descriptor identity does not match ${descriptor.id}`,
              )
            }
            const descriptorTurn = descriptor.payload.dispatchTurn
            if (!descriptorTurn) {
              throw new Error(`dispatch_agent ${targetAgentID} Session ${sessionID} descriptor has no dispatch Turn`)
            }
            const descriptorMatchesDispatch = (() => {
              if (descriptorTurn.kind !== turn.kind) return false
              if (turn.kind === "continuation") {
                return isDeepStrictEqual(descriptorTurn, turn)
              }
              if (descriptorTurn.kind !== "initial") return false
              const {
                initial_user_message_id: _messageID,
                initial_control_text_parts: _parts,
                ...descriptorBase
              } = descriptorTurn.task_authority
              const {
                initial_user_message_id: _baseMessageID,
                initial_control_text_parts: _baseParts,
                ...turnBase
              } = turn.task_authority
              return (
                turn.task_authority.initial_user_message_id === undefined &&
                turn.task_authority.initial_control_text_parts.length === 0 &&
                descriptorTurn.task_authority.initial_user_message_id !== undefined &&
                descriptorTurn.task_authority.initial_control_text_parts.length > 0 &&
                isDeepStrictEqual(
                  { ...descriptorTurn, task_authority: descriptorBase },
                  { ...turn, task_authority: turnBase },
                )
              )
            })()
            if (!descriptorMatchesDispatch) {
              throw new Error(
                `dispatch_agent ${targetAgentID} Session ${sessionID} descriptor does not match dispatch ${origin.dispatchID}`,
              )
            }
            const currentMessageAuthority = descriptor.payload.messageAuthority
            if (
              descriptorTurn.kind === "initial" &&
              (currentMessageAuthority.user_message_id !== descriptorTurn.task_authority.initial_user_message_id ||
                !isDeepStrictEqual(
                  currentMessageAuthority.control_text_parts,
                  descriptorTurn.task_authority.initial_control_text_parts,
                ))
            ) {
              throw new Error(
                `dispatch_agent ${targetAgentID} Session ${sessionID} initial and current message authority differ`,
              )
            }
            {
              const messageID = currentMessageAuthority.user_message_id
              const message = Database.use((db) =>
                db
                  .select({ id: MessageTable.id })
                  .from(MessageTable)
                  .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, sessionID)))
                  .get(),
              )
              const textParts = Database.use((db) =>
                db
                  .select({ id: PartTable.id, data: PartTable.data })
                  .from(PartTable)
                  .where(eq(PartTable.message_id, messageID))
                  .all()
                  .filter((part) => part.data.type === "text"),
              )
              const expected = new Map(
                currentMessageAuthority.control_text_parts.map((part) => [part.part_id, part.text_sha256]),
              )
              const controlTextParts = textParts.filter(
                (part) => expected.has(part.id) || !isHostRuntimeContextPart(part.data),
              )
              if (
                !message ||
                controlTextParts.length !== expected.size ||
                controlTextParts.some((part) => {
                  const data = part.data
                  const text = (data as { text?: unknown }).text
                  return (
                    data.type !== "text" ||
                    typeof text !== "string" ||
                    expected.get(part.id) !== controlTextSHA256(text)
                  )
                })
              ) {
                throw new Error(
                  `dispatch_agent ${targetAgentID} Session ${sessionID} initial message bundle does not match its descriptor`,
                )
              }
            }
            const lineage = recordedLineage
            if (!lineage) throw new Error(`dispatch_agent ${targetAgentID} has no preclaimed lineage`)
            commitAcceptedDispatchLineage(lineage, admission)
            closeAdmissionHold()
            return { artifactID: lineage.artifactID }
          },
          releaseAdmission,
        }
      }) satisfies OpenDispatchAgentLineage,
    })
    dispatchAgentToolCache = dispatchAgentTool
    return dispatchAgentTool
  }
  return materializeDispatchAgentTool
}
