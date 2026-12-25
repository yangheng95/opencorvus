import { canonicalWireSha256 } from "@/util/canonical-digest"
/**
 * Orchestrator — master agent in the Agent Team architecture.
 *
 * Per specs/current/architecture/16-unified-teardown.md §3, the orchestrator is woken by an
 * event envelope containing typed lifecycle, root-message, operator-intent, or coordination
 * evidence. The envelope is not persisted workflow state. On every wake it reads its full state
 * from the describe layer and artifact stream, then decides what to do next. Optional diagnostic
 * notes are never user-authored content or a substitute for typed wake identity.
 *
 * The orchestrator is the only task-level decision maker. It reads the
 * describe/artifact snapshot on every wake and chooses which specialist tool
 * to invoke next from exact projected capabilities and durable task evidence.
 * Specialist agents own their structured artifacts, but task lifecycle stays
 * here.
 *
 * ── Why this file does NOT use `runAgentSession` ───────────────────────────
 *
 * The orchestrator is the HOST of the worker-session pattern that
 * `src/agent/runner.ts` abstracts — not a user of that pattern. Worker
 * agents (build, visual QA, integrity, requirements, architect,
 * frontend-design, intent-analysis) collapse into the runner's shape because
 * they all share a single composed system prompt, physical streamed Turn
 * termination, thrown AgentRunError on stream / abort failure, and no
 * step-level coordination.
 *
 * The orchestrator deliberately diverges on every one of those axes:
 *   - Two-part system prompt (static + per-model-turn describe / iteration / verdict)
 *   - Orchestrator tools return evidence to the same reasoning turn; they do
 *     not end scheduling through host-side deferred-stop gates.
 *   - Stream errors are persisted as `engine_artifact kind="orchestrator-
 *     stream-error"`. After the canonical LLM Activity retries are exhausted,
 *     the physical Session and Task execution window are terminalized. A
 *     later operator Retry creates a fresh execution window.
 *   - Per-Session physical ownership and durable Task ingress delivery sit
 *     OUTSIDE any single processTask invocation; the
 *     runner has no analog because workers do not own their own dispatch.
 *
 * See the matching NON-GOAL section in `src/agent/runner.ts` for the full
 * rationale. Anyone tempted to "consolidate orchestrator onto the runner"
 * is looking at the abstraction upside-down — the orchestrator IS the host
 * the runner is a building block of.
 * ───────────────────────────────────────────────────────────────────────────
 */

import { ensureSessionGenomePin } from "@/rsi/session-pin"
import { GenomeTreeCache } from "@/rsi/tree-cache"

import { ProviderTransform } from "@/provider/transform"
import { EffectiveConfig } from "@/config/effective"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { MCP } from "@/mcp"
import { resolveAgentModel } from "@/agent/model"
import { HostAgentRegistry } from "@/agent/host-agent-registry"

import { recordToolExecuteErrorsForFinalMessage } from "@/agent/runner"
import { AgentRunError, buildHardErrorFromFinalMessage } from "@/runtime/run-error"
import type { Session } from "@/session"
import { SessionContext } from "@/session/context"
import { SessionPrompt } from "@/session/prompt/execution"
import { defer } from "@/util/defer"
import {
  SessionRuntimeContractBusyError,
  SessionRuntimeContractStore,
  type SessionRuntimeContract,
} from "@/session/runtime-contract"
import { SessionPromptLoopFinishedError, SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSessionStatus, publishSettledSessionTerminalStatus } from "@/session/status-publication"
import type { Message } from "@/session/message"
import { SessionEventLog } from "@/session/event-log"
import { MessageStore } from "@/session/message-store"
import { createAcceptanceEpochCheckpoint } from "@/mission/acceptance-checkpoint"
import { currentTaskAcceptanceRepair } from "@/mission/acceptance-ledger"
import { Instance } from "@/project/instance"
import { provideInitializedProjectExecution } from "@/project/independent-project-execution"
import { Identifier } from "@/id/id"
import { cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { bindRuntimeToolFactories, createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import { createExactOrchestratorTool } from "./tools"

import { requireTask } from "@/engine/store"
import { Database, NotFoundError } from "@/storage/db"
import { describeTask, renderTaskExecutionFact, type TaskDesc } from "@/engine/describe"
import { resolvePinnedTaskSchedulerTurnProjection } from "@/engine/task-package-projection"
import { TaskCreatorMetadata } from "@/task-api/task-creator"
import { prepareTaskRootMessageDelivery } from "@/task-api/task-root-message"

import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { AgentTrace } from "@/trace"

import { missionAcceptanceRepairForEvent, type OrchestratorEvent } from "@/engine/orchestrator-event"
import { taskOrchestratorSession } from "./task-session"
import {
  log,
  serializeOrchestratorTaskError,
  recordOrchestratorSessionHardError,
  recordOrchestratorSessionErrorEnvelope,
  settleOrchestratorStartupFailure,
  settleOrchestratorExecutionFailure,
} from "./invocation-failure"
import { renderTaskProjectionContext } from "./task-projection"
import {
  hasSessionCreatorMessage,
  isCurrentWakeIngress,
  orchestratorUserText,
  renderWakeProvenanceNotice,
  currentOrchestratorControlMessage,
  assertSessionCreatorMessageAbsent,
  assertOrchestratorControlIdentityUnoccupied,
  orchestratorControlPromptInput,
  controlPreflight,
  materializeOrReuseCurrentOrchestratorControlMessage,
} from "./orchestrator-control"
import { renderTaskAttachmentInventory, buildSystemParts } from "./agent-prompt"
export { ORCHESTRATOR_INSTRUCTIONS } from "./agent-prompt"

export {
  type TaskProjectionChange,
  renderTaskProjectionFull,
  renderTaskProjectionDelta,
  applyTaskProjectionDelta,
  renderTaskProjectionContext,
} from "./task-projection"
export {
  OrchestratorControlIdentityConflictError,
  orchestratorUserText,
  renderTaskRuntimeDirectory,
  renderWakeProvenanceNotice,
  type CurrentOrchestratorControlMessage,
  currentOrchestratorControlMessage,
  materializeOrReuseCurrentOrchestratorControlMessage,
  isCurrentWakeIngress,
  renderInitialDispatchContractInstruction,
} from "./orchestrator-control"

export function recordOrchestratorTurnTraceForSession(
  session: Session.Info,
  input: Parameters<typeof AgentTrace.recordAgentTurn>[0],
): void {
  SessionContext.provide(session, () => {
    AgentTrace.recordAgentTurn(input)
  })
}

export function recordOrchestratorTurnTraceBestEffort(
  session: Session.Info,
  input: Parameters<typeof AgentTrace.recordAgentTurn>[0],
  write: typeof recordOrchestratorTurnTraceForSession = recordOrchestratorTurnTraceForSession,
): void {
  try {
    write(session, input)
  } catch (error) {
    log.error("post-terminal orchestrator trace persistence failed", {
      sessionID: session.id,
      taskID: input.taskID,
      kind: input.kind,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

const SESSION_BASELINE_CACHE_LIMIT = 128
type SessionBaseline = { checkpointSeq: number; baseline: TaskDesc }
const sessionBaselineTaskProjections = new Map<string, SessionBaseline>()

function rememberSessionBaseline(sessionID: string, entry: SessionBaseline): void {
  if (sessionBaselineTaskProjections.size >= SESSION_BASELINE_CACHE_LIMIT && !sessionBaselineTaskProjections.has(sessionID)) {
    const oldestKey = sessionBaselineTaskProjections.keys().next().value
    if (oldestKey) sessionBaselineTaskProjections.delete(oldestKey)
  }
  sessionBaselineTaskProjections.set(sessionID, entry)
}

export namespace Orchestrator {
  export async function processTask(
    taskID: string,
    event?: OrchestratorEvent,
    wakeSignal?: AbortSignal,
    wakeID?: string,
    activationID?: string,
    predecessorID?: string,
  ): Promise<string | undefined> {
    return processInvocation(taskID, event, wakeSignal, wakeID, activationID, predecessorID)
  }

  async function processInvocation(
    taskID: string,
    event?: OrchestratorEvent,
    wakeSignal?: AbortSignal,
    wakeID?: string,
    activationID?: string,
    predecessorID?: string,
  ): Promise<string | undefined> {
    const task = requireTask(taskID)

    const executionSignal = wakeSignal ?? new AbortController().signal

    let agentSessionID: string | undefined
    let agentSessionInfo: Session.Info | undefined
    let executionInputMessageID: string | undefined
    let promptCancellationReceipt: SessionPromptState.CancellationReceipt | undefined
    let wakeStartMessageID: string | undefined
    let promptInFlight = false
    let schedulerMcpOwner: MCP.ScopedConnectionOwner | undefined
    let installedRuntimeContract: SessionRuntimeContract | undefined
    try {
      if (!task.session_id) {
        log.error("orchestrator: no session_id on task", { taskID })
        return
      }
      // Own one durable participant before any scheduler preparation that can
      // fail. This Session is the real lifecycle/audit identity even when no
      // LLM message is ever materialized.
      const agentSession = await taskOrchestratorSession(task)
      agentSessionID = agentSession.id
      agentSessionInfo = agentSession
      using preparation = await SessionRuntimeContractStore.claimOrchestratorPreparation(agentSession.id)
      const commitParticipantDelivery = event?.rootMessage
        ? await prepareTaskRootMessageDelivery({
            task,
            messageID: event.rootMessage.messageID,
            orchestratorSessionID: agentSession.id,
          })
        : undefined
      wakeStartMessageID = MessageStore.latestPosition(agentSession.id)?.id

      const profileScope = task.session_id ? { sessionID: task.session_id } : { taskID: task.id }
      const [schedulerConfig, schedulerProjectDirectory, schedulerCapabilityDirectory] = await Promise.all([
        EffectiveConfig.effective(profileScope),
        EffectiveConfig.directory(profileScope),
        EffectiveConfig.capabilityProjectDirectory(profileScope),
      ])
      const {
        schedulerCapability,
        skillProjection,
      } = await resolvePinnedTaskSchedulerTurnProjection({
        taskID,
        projectDirectory: schedulerCapabilityDirectory,
        config: schedulerConfig,
      })
      // 1. Resolve model — strict config only: agent.orchestrator.model first,
      //    then top-level model. Missing config is a task-visible startup
      //    failure, never a silent return or implicit provider fallback.
      const host = await HostAgentRegistry.get("orchestrator", { config: schedulerConfig })
      const model = await resolveAgentModel(host.name, { sessionID: task.session_id })

      // 2. LLM context is reconstructed from DB state (Delivery Slice
      //    revisions, Sessions, dispatch lineage, Artifacts, and decision log)
      //    via buildSystemParts on each invocation;
      //    the durable task-level Orchestrator Session is reused on every wake.
      const schedulerDispatchAgents = [...skillProjection.schedulerOnlyAgents, ...skillProjection.projectedAgents]

      schedulerMcpOwner = MCP.createScopedConnectionOwner(`orchestrator:${taskID}:${agentSession.id}`)
      const projectedToolIDs = PromptProfileResolver.schedulerRuntimeToolIDs(schedulerCapability)
      const builtInToolIDs = new Set(schedulerCapability.builtInToolIDs)
      const materializeBuiltInTool = (toolID: string) =>
        createExactOrchestratorTool({
          toolID,
          taskID,
          agentSessionID: agentSession.id,
          sendSchedulerMessage,
          signal: executionSignal,
          dispatchAgents: schedulerDispatchAgents,
          rootMessage: event?.rootMessage,
          missionAcceptanceRepair: missionAcceptanceRepairForEvent(event),
        })
      const materializeProjectedTool = async (toolID: string) => {
        if (builtInToolIDs.has(toolID)) return materializeBuiltInTool(toolID)
        const exact = await PromptProfileResolver.exactProjectedExtensionTool({
          capability: schedulerCapability,
          providerName: toolID,
          runtimeTool: materializeBuiltInTool,
          taskID,
          projectDirectory: schedulerProjectDirectory,
          toolDirectory: schedulerProjectDirectory,
          connectionOwner: schedulerMcpOwner!,
        })
        if (!exact) {
          throw new Error(`Scheduler Tool factory ${toolID} did not materialize its exact leaf.`)
        }
        return exact
      }

      // 4. Build prompt. Each newly constructed Orchestrator child receives
      //    the original task brief once, authored by the durable task creator.
      //    Follow-up operator text remains in its real root message. The wake
      //    projects its exact identity without prescribing a retrieval tool. Typed Retry and
      //    Mission resume occurrences stay in the system control projection. Exact terminal
      //    occurrences additionally materialize one durable, visible Orchestrator-authored control
      //    Message so the provider and transcript share the same current input.
      //    A wake can span multiple model turns while dispatch_agent waits for
      //    a child, so the contract resolves DB-backed task context per turn.
      const orchestratorGenomePin = ensureSessionGenomePin({
        sessionID: agentSession.id,
        projectID: task.project_id,
        providerID: model.providerID,
        modelID: model.id,
        apiModelID: model.api.id,
        catalogFamily: model.family,
        configRevision: canonicalWireSha256("rsi-config", schedulerConfig),
      })
      let systemContext = await GenomeTreeCache.providePin(orchestratorGenomePin, () =>
        buildSystemParts(
          task,
          event,
          schedulerCapability,
          schedulerDispatchAgents,
          schedulerProjectDirectory,
          agentSession.id, { providerID: model.providerID, modelID: model.id },
        ),
      )
      const stableSystemPrefix = systemContext.parts.slice(0, 2)
      const wakeIngressDetails = systemContext.wakeIngressDetails
      let sessionBaseline = sessionBaselineTaskProjections.get(agentSession.id)
      const appendUserMessage = !hasSessionCreatorMessage(agentSession.id)
      const hasTypedControlOccurrence = Boolean(event && wakeID && isCurrentWakeIngress(event) && !event.rootMessage)
      const materializeCreatorBeforeTypedControl = appendUserMessage && hasTypedControlOccurrence
      const appendCreatorMessage = appendUserMessage && !hasTypedControlOccurrence
      const taskCreator = TaskCreatorMetadata.parse(task.metadata)
      const userText = appendCreatorMessage ? orchestratorUserText(task) : ""
      // Build attachment inventory when the task has file attachments. Wakes
      // carry link/index refs only; no hidden model-only file parts are added.
      // Project packages may explicitly project `read` to the Orchestrator.
      // The inventory tells it which task-owned refs are available for an
      // explicit, typed dispatch binding; no hidden forwarding occurs.
      const allAttachments = Array.isArray(task.attachments)
        ? (task.attachments as Array<{ sha?: string; url?: string; mime?: string; size?: number; filename?: string }>)
        : undefined
      const inventoryText = renderTaskAttachmentInventory(
        allAttachments,
        appendCreatorMessage,
        schedulerCapability.builtInToolIDs.includes("read"),
      )
      const wakeProvenanceNotice = renderWakeProvenanceNotice(event, taskID, wakeID)
      const hasCurrentWakeIngress = isCurrentWakeIngress(event)
      const currentControlMessage =
        hasCurrentWakeIngress && wakeID
          ? currentOrchestratorControlMessage(event, taskID, wakeID, predecessorID)
          : undefined
      const currentSchedulerInputMessageID = event?.rootMessage ? event.rootMessage.messageID : undefined
      const currentVisibleInputMessageID = currentControlMessage?.messageID ?? currentSchedulerInputMessageID
      executionInputMessageID = currentVisibleInputMessageID
      const resolveRuntimeSystem = async () => {
        requireTask(taskID)
        const checkpointSeq = SessionEventLog.latestSeq(agentSession.id, "compaction_checkpoint")
        const liveTaskProjection = await describeTask(taskID)
        const taskProjection = renderTaskProjectionContext(
          sessionBaseline?.checkpointSeq === checkpointSeq ? sessionBaseline.baseline : undefined,
          liveTaskProjection,
        )
        sessionBaseline = { checkpointSeq, baseline: taskProjection.baseline }
        rememberSessionBaseline(agentSession.id, sessionBaseline)
        systemContext = {
          parts: [...stableSystemPrefix, ...taskProjection.parts],
          snapshot: liveTaskProjection,
          wakeIngressDetails,
        }
        const currentIngressBase = currentControlMessage
          ? "The last visible input Message is the exact current Orchestrator-authored control occurrence. Resolve that Message before using older conversation history; its durable identities and facts are authoritative for this decision pass."
          : currentSchedulerInputMessageID
            ? "The last visible input Message is the exact current Mission/Orchestrator scheduler message. Respond to that real participant Message before using older conversation history."
            : wakeProvenanceNotice
        const currentIngressSystemNotice = [wakeIngressDetails, currentIngressBase].filter(Boolean).join("\n\n")
        const baseLabels = [
          "runtime:orchestrator-instructions",
          "runtime:orchestrator-wake-and-capabilities",
          ...taskProjection.labels,
        ]
        const projection = systemContext.parts.map((text, index) => ({
          label: baseLabels[index] ?? `runtime:orchestrator-system[${index}]`,
          text,
        }))
        if (!(appendCreatorMessage && !hasCurrentWakeIngress)) {
          projection.push({ label: "runtime:orchestrator-current-ingress", text: currentIngressSystemNotice })
        }
        if (inventoryText.trim()) {
          projection.push({ label: "runtime:orchestrator-attachment-inventory", text: inventoryText })
        }
        projection.push({
          label: "runtime:orchestrator-current-task-execution",
          text: renderTaskExecutionFact({ taskID, activityStatus: liveTaskProjection.status }),
        })
        return {
          parts: projection.map((part) => part.text),
          labels: projection.map((part) => part.label),
        }
      }
      // Build PromptInput.parts. Text only; attachment media is referenced by
      // URL/index in the prompt inventory.
      const parts: Array<{ type: "text"; text: string }> = appendCreatorMessage
        ? [{ type: "text", text: userText }]
        : []
      const partsWithIds = parts.map((p) => ({ ...p, id: Identifier.ascending("part") }))
      const creatorPartsWithIds = [{ type: "text" as const, text: orchestratorUserText(task) }].map((part) => ({
        ...part,
        id: Identifier.ascending("part"),
      }))

      log.info("orchestrator starting", {
        taskID,
        note: event?.note,
        sessionID: agentSession.id,
        model: `${model.providerID}/${model.id}`,
        toolCount: projectedToolIDs.length,
        expertSquadID: schedulerCapability.expertSquadID,
        projectionHash: schedulerCapability.projectionHash,
      })

      // Abort hooks translate external interrupts to SessionPrompt.cancel on
      // the orchestrator session via the shared SubagentRuntime cancellation
      // seam. Only Task/Mission/Project/Process-wide destructive cancellation
      // cascades bottom-up to descendant sessions; ephemeral wake aborts stay
      // isolated to the orchestrator root session.
      const abortProjectID = Instance.project.id
      const resolveAbortOrigin = SubagentRuntime.createCancellationOriginResolver({
        signal: executionSignal,
        targetSessionID: agentSession.id,
        fallback: {
          actor: "orchestrator",
          source: "orchestrator.abort_cascade",
          surface: "orchestrator",
          reason: "Orchestrator execution signal aborted",
          taskID,
        },
      })
      const abortBridge = SubagentRuntime.bridgeAbortSignal({
        signal: executionSignal,
        session: agentSession,
        projectID: abortProjectID,
        cascadePolicy: "task-wide-only",
        resolveOrigin: resolveAbortOrigin,
        cancelSession: ({ session: target, origin, cascaded }) => {
          cancelSessionPromptInScope({
            session: target,
            taskID,
            handle: cascaded ? "orchestrator.abort-cascade" : "orchestrator.wake-abort",
            origin,
            settleBeforeReuse: false,
          })
        },
      })

      const streamErrors: Array<{ reason: string; errorName?: string }> = []
      const errorUnsub = SubagentRuntime.subscribeSessionStreamErrors({
        sessionID: agentSession.id,
        agentID: host.name,
        onError: (err) => streamErrors.push({ reason: err.reason, errorName: err.name }),
      })

      // 5. Run the orchestrator session — tools via SessionRuntimeContract.
      //    Step limit lives on agent.orchestrator.steps.
      let finalMessage: Message.WithParts | undefined
      let promptGenerationOwner: AbortSignal | undefined
      const finalMessagePromptOwner = () => {
        if (!finalMessage) return undefined
        return SubagentRuntime.verifyPromptGenerationOwner({
          sessionID: agentSession.id,
          finalMessageID: finalMessage.info.id,
          authority: SessionPrompt,
        })
      }
      try {
        // Transfer ownership synchronously. Earlier failures release the claim on scope exit.
        preparation[Symbol.dispose]()
        const runtimeContract = SessionRuntimeContractStore.set(
          agentSession.id,
          {
            identity: {
              identityKind: "projected-scheduler",
              sessionID: agentSession.id,
              ...schedulerCapability.identity,
              expertSquadID: schedulerCapability.expertSquadID,
              packageRevision: schedulerCapability.packageRevision,
              taskID,
              contractKind: "orchestrator-wake",
              ...(wakeID && event
                ? {
                    taskIngressID: wakeID,
                    taskIngressActivationID: activationID,
                    taskIngressPredecessorID: predecessorID,
                  }
                : {}),
              ...(currentVisibleInputMessageID ? { inputMessageID: currentVisibleInputMessageID } : {}),
              installedAt: Date.now(),
            },
            skillProjection,
            harnessGrants: PromptProfileResolver.schedulerHarnessGrants({
              taskID,
              capability: schedulerCapability,
              projectedToolIDs,
            }),
            projectDirectory: schedulerProjectDirectory,
            includeMcpTools: false,
            system: resolveRuntimeSystem,
            systemMode: "complete",
            // A follow-up durable ingress is an explicit runtime wake. The
            // creator occurrence is carried by its real user Message, so it
            // reaches the same boundary through Session standby instead of
            // arming a second wake during that Message's commit.
            runOnce: !appendCreatorMessage,
            resources: {
              mcp: schedulerMcpOwner,
              tools: createRuntimeToolOwner({
                leaves: bindRuntimeToolFactories({
                  toolIDs: projectedToolIDs,
                  kind: "projected",
                  factoryInput: (toolID) => ({ source: "scheduler-projection", tool_id: toolID }),
                  materialize: materializeProjectedTool,
                }),
              }),
            },
          },
          { armWake: !currentVisibleInputMessageID },
        )
        installedRuntimeContract = runtimeContract
        if (commitParticipantDelivery && !currentControlMessage) {
          commitParticipantDelivery(() =>
            Database.effect(() => {
              SessionRuntimeContractStore.armPendingWake(agentSession.id, runtimeContract)
            }),
          )
          wakeStartMessageID = event!.rootMessage!.messageID
        }
        if (materializeCreatorBeforeTypedControl) {
          if (SessionPrompt.hasGeneration(agentSession.id)) {
            throw new Error(
              `Fresh Orchestrator creator Message cannot be materialized while Session ${agentSession.id} has a prompt owner`,
            )
          }
          if (!currentControlMessage) {
            throw new Error(`Fresh typed Orchestrator creator requires an exact control occurrence`)
          }
          assertSessionCreatorMessageAbsent(agentSession.id)
          assertOrchestratorControlIdentityUnoccupied(currentControlMessage)
          await SessionPrompt.persistNoReplySequence([
            {
              input: {
                sessionID: agentSession.id,
                author: taskCreator.actor,
                model: { providerID: model.providerID, modelID: model.api.id },
                agent: "orchestrator",
                byteMaterializationProjectID: agentSession.projectID,
                noReply: true,
                parts: creatorPartsWithIds,
              },
              hooks: {
                preflightBundle: () => assertSessionCreatorMessageAbsent(agentSession.id),
              },
            },
            {
              input: orchestratorControlPromptInput({
                session: agentSession,
                model: { providerID: model.providerID, modelID: model.api.id },
                control: currentControlMessage,
              }),
              hooks: {
                skipPendingDelivery: true,
                preflightBundle: controlPreflight(currentControlMessage),
                beforeVisibilityEffects: () =>
                  Database.effect(() => {
                    SessionRuntimeContractStore.armPendingWake(agentSession.id, runtimeContract)
                  }),
              },
            },
          ])
        }
        promptInFlight = true
        if (currentControlMessage && !materializeCreatorBeforeTypedControl) {
          const materialized = await materializeOrReuseCurrentOrchestratorControlMessage({
            session: agentSession,
            model: { providerID: model.providerID, modelID: model.api.id },
            control: currentControlMessage,
            commitParticipantDelivery,
            beforeVisibilityEffects: () =>
              Database.effect(() => {
                SessionRuntimeContractStore.armPendingWake(agentSession.id, runtimeContract)
              }),
          })
          if (materialized === "reused") {
            const latestUserMessageID = MessageStore.latestPosition(agentSession.id, "user")?.id
            if (latestUserMessageID !== currentControlMessage.messageID) {
              throw new Error(
                `Orchestrator control Message ${currentControlMessage.messageID} is not the current visible input for ` +
                  `${agentSession.id}; latest user Message is ${latestUserMessageID ?? "<none>"}`,
              )
            }
            SessionRuntimeContractStore.armPendingWake(agentSession.id, runtimeContract)
          }
        } else if (currentSchedulerInputMessageID) {
          const currentMessage = await MessageStore.get({
            sessionID: agentSession.id,
            messageID: currentSchedulerInputMessageID,
          })
          if (currentMessage.info.role !== "user") {
            throw new Error(`Scheduler input Message ${currentSchedulerInputMessageID} must have role=user.`)
          }
          const latestUserMessageID = MessageStore.latestPosition(agentSession.id, "user")?.id
          if (latestUserMessageID !== currentSchedulerInputMessageID) {
            throw new Error(
              `Scheduler input Message ${currentSchedulerInputMessageID} is not the current visible input for ` +
                `${agentSession.id}; latest user Message is ${latestUserMessageID ?? "<none>"}`,
            )
          }
          SessionRuntimeContractStore.admitVisibleWake(agentSession.id, runtimeContract, currentSchedulerInputMessageID)
        }
        if (missionAcceptanceRepairForEvent(event)) {
          if (!currentControlMessage) {
            throw new Error(`Mission acceptance resume has no current Orchestrator control Message.`)
          }
          const repair = currentTaskAcceptanceRepair(taskID)
          if (
            !repair ||
            repair.artifactID !== missionAcceptanceRepairForEvent(event)!.acceptanceLedgerRevisionArtifactID ||
            repair.revision.gap.gap_id !== missionAcceptanceRepairForEvent(event)!.acceptanceGap.gap_id
          ) {
            throw new Error(`Mission acceptance resume does not match the current Task acceptance ledger.`)
          }
          const source = await MessageStore.get({
            sessionID: agentSession.id,
            messageID: currentControlMessage.messageID,
          })
          if (source.info.role !== "user") {
            throw new Error(`Mission acceptance checkpoint source ${source.info.id} must be a user Message.`)
          }
          await createAcceptanceEpochCheckpoint({
            sessionID: agentSession.id,
            source: source.info,
            taskID,
            ledgerRevisionArtifactID: repair.artifactID,
            gap: repair.revision.gap,
            ledgerRevision: repair.ledgerRevision,
          })
        }
        finalMessage = await SessionPrompt.withPromptOwnerCapture(
          agentSession.id,
          (owner) => {
            if (promptGenerationOwner && promptGenerationOwner !== owner) {
              throw new Error(`Session ${agentSession.id} orchestrator Turn captured multiple prompt generation owners`)
            }
            promptGenerationOwner = owner
            if (executionSignal.aborted && !owner.aborted) {
              SessionPromptState.cancelOwned(agentSession.id, agentSession.directory, owner, { origin: resolveAbortOrigin() })
            }
          },
          () =>
            SessionContext.provide(agentSession, () =>
              provideInitializedProjectExecution({
                directory: agentSession.directory,
                fn: async () => {
                  executionSignal.throwIfAborted()
                  const result = appendCreatorMessage
                    ? ((await SessionPrompt.prompt({
                        sessionID: agentSession.id,
                        author: taskCreator.actor,
                        model: { providerID: model.providerID, modelID: model.api.id },
                        agent: "orchestrator",
                        byteMaterializationProjectID: agentSession.projectID,
                        parts: partsWithIds,
                      }, { signal: executionSignal })) as Message.WithParts)
                    : ((await SessionPrompt.loop({
                        sessionID: agentSession.id,
                        peer_wait_signal: executionSignal,
                        ...(currentVisibleInputMessageID ? { reply_to_message_id: currentVisibleInputMessageID } : {}),
                      })) as Message.WithParts)
                  if (runtimeContract.runOnce) {
                    await SessionRuntimeContractStore.finishWake(agentSession.id, runtimeContract, { kind: "returned" })
                  }
                  return result
                },
              }),
            ),
        )
        if (promptGenerationOwner && finalMessage?.info.role === "assistant" && finalMessage.info.parentID) {
          await SessionStatus.waitForExecutionSettlement({
            sessionID: agentSession.id,
            inputMessageID: finalMessage.info.parentID,
            owner: promptGenerationOwner,
          })
        }
        promptInFlight = false
      } catch (error) {
        if (installedRuntimeContract?.runOnce) {
          await SessionRuntimeContractStore.finishWake(agentSession.id, installedRuntimeContract, {
            kind: "terminated", cause: error,
          }).catch(() => undefined)
        }
        throw error
      } finally {
        await using _release = defer(async () => {
          errorUnsub()
          abortBridge.dispose()
          if (executionSignal.aborted) await abortBridge.trigger().catch(() => undefined)
          if (installedRuntimeContract) {
            await SessionRuntimeContractStore.dispose(agentSession.id, installedRuntimeContract)
          }
        })
        promptCancellationReceipt = promptGenerationOwner
          ? SessionPromptState.cancellationReceipt(agentSession.id, agentSession.directory, promptGenerationOwner)
          : undefined
        const occurrence = SessionStatus.executionOccurrence(agentSession.id)
        if (!executionInputMessageID && promptGenerationOwner && occurrence?.owner === promptGenerationOwner) {
          executionInputMessageID = occurrence.inputMessageID
        }
        // A cancelled attachment returns before its own prompt generation unwinds.
        // A peer or a successor can remain in standby indefinitely.
        if (promptInFlight && promptGenerationOwner?.aborted) {
          await SessionPrompt.waitForOwnedFinish(agentSession.id, agentSession.directory, promptGenerationOwner)
        }
      }

      const assistantInfo = finalMessage?.info as Message.Assistant | undefined
      log.info("orchestrator finished", {
        taskID,
        note: event?.note,
        sessionID: agentSession.id,
        finishReason: assistantInfo?.finish,
        streamErrors: streamErrors.length,
      })

      if (finalMessage) {
        const hardError = buildHardErrorFromFinalMessage({
          kind: "orchestrator",
          agentName: "orchestrator",
          finalMessage,
          effectiveOutputLimit: ProviderTransform.maxOutputTokens(model, schedulerConfig),
        })
        if (hardError) throw hardError
      }

      const settledNaturalReply =
        !executionSignal.aborted &&
        streamErrors.length === 0 &&
        Boolean(assistantInfo?.finish) &&
        !assistantInfo?.finish?.includes("tool") &&
        assistantInfo?.finish !== "error" &&
        !assistantInfo?.error
      if (settledNaturalReply) {
        await publishSessionStatus(
          agentSession,
          { type: "terminal", reason: "completed" },
          { promptGenerationOwner: finalMessagePromptOwner() },
        )
      }

      if (finalMessage) {
        await recordToolExecuteErrorsForFinalMessage({
          taskID,
          finalMessage,
        })
      }
      if (AgentTrace.isEnabled()) {
        recordOrchestratorTurnTraceBestEffort(agentSession, {
          sessionID: agentSession.id,
          parentSessionID: task.session_id ?? undefined,
          taskID,
          agentName: "orchestrator",
          kind: "orchestrator_wake",
          finishReason: assistantInfo?.finish,
          finalMessageID: finalMessage?.info.id,
          streamErrors: streamErrors.map((e) => ({ reason: e.reason, name: e.errorName })),
        })
      }

      // Stream failures (mid-stream protocol violations, provider onError,
      // session-llm idle abort) are recorded as an append-only artifact.
      // Per rule 23 we do NOT transition the task to `failed` here AND we
      // do NOT auto-rewake — both are state-machine reactions. The next
      // external wake re-enters processTask; the LLM reads the abort fact
      // via describe and decides itself (retry, re-dispatch, manage_task
      // action=fail_task, or ask the operator).
      if (streamErrors.length > 0) {
        const first = streamErrors[0]
        const reason = `${first?.errorName ?? "stream-error"}: ${first?.reason ?? "unknown"}`
        log.warn("orchestrator stream failure surfaced as artifact", {
          taskID,
          streamErrors: streamErrors.length,
          firstFailureName: first?.errorName,
        })
        const { recordOrchestratorStreamError } = await import("@/engine/persist")
        const now = Date.now()
        recordOrchestratorStreamError({
          taskID,
          reason,
          errorName: first?.errorName,
          sessionID: agentSession.id,
          now,
        })
      }
      return finalMessage?.info.id
    } catch (error) {
      // A competing delivery never acquired this turn. Its rejection cannot
      // terminalize the active participant or the Task that still owns it.
      if (!installedRuntimeContract && error instanceof SessionRuntimeContractBusyError) throw error
      //
      // Three distinct catch paths share this handler:
      //  (1) Scheduler startup failure before this wake materializes a
      //      message. Settled below through durable infrastructure, Session,
      //      and Task terminal facts.
      //  (2) Hard failure after a message exists — provider 4xx, stream
      //      protocol violation, tool exec error. Recorded as an
      //      orchestrator-stream-error artifact AND stamped on task.error
      //      so the UI surfaces "task is broken" and orphan-recovery can
      //      see the cause.
      //  (3) Physical wake cancellation mid-prompt — an exact root/child
      //      prompt controller or `cancelTask` requested cancellation.
      //      SessionPromptState.cancel rejected the prompt with the structured
      //      ExecutionCancellationError contract, which lands here.
      //      Previously the handler returned silently on executionSignal.aborted,
      //      so the next wake's describe block had no record of the in-flight
      //      turn being killed — the LLM saw a half-conversation with
      //      dangling tool_use blocks and no signal it had been pre-empted.
      //      Per rule 23 the artifact is the single source of truth for
      //      stream failures; the next wake reads it via describe and
      //      decides whether to retry / restart / fail. We do NOT stamp
      //      task.error on an abort: aborts are control-flow signals,
      //      not task-broken states.
      const cancellation = isExecutionCancellationError(error)
        ? error
        : isExecutionCancellationError(executionSignal.reason)
          ? executionSignal.reason
          : undefined
      const wasCancelled = executionSignal.aborted || cancellation !== undefined
      // A second wake may attach to the Session while the current prompt owner
      // is still unwinding. Its natural closure rejects that attached caller
      // with this exact disposition; the occurrence is not a provider,
      // scheduler, or Task failure. The accepted ingress remains authoritative and
      // will reconstruct current facts on its own turn.
      if (error instanceof SessionPromptLoopFinishedError && !wasCancelled) {
        log.info("orchestrator prompt owner closed before attached wake produced a result", {
          taskID,
          note: event?.note,
          promptSessionID: error.sessionID,
        })
        throw error
      }
      const structured = serializeOrchestratorTaskError(error)
      const latestMessageID = agentSessionID ? MessageStore.latestPosition(agentSessionID)?.id : undefined
      const failedBeforeMessageMaterialized =
        !wasCancelled && (!agentSessionID || latestMessageID === wakeStartMessageID)
      const abortReasonText = (() => {
        if (!wasCancelled) return undefined
        if (cancellation) return cancellation.origin.reason
        const reason = executionSignal.reason
        if (typeof reason === "string" && reason.length > 0) return reason
        if (reason instanceof Error && reason.message) return reason.message
        return "orchestrator aborted"
      })()
      const logLevel = wasCancelled ? log.info : log.error
      logLevel(wasCancelled ? "orchestrator aborted mid-prompt" : "orchestrator failed", {
        taskID,
        note: event?.note,
        errorName: wasCancelled ? "OrchestratorAborted" : structured.envelope.errorName,
        error: wasCancelled ? abortReasonText : structured.message,
        data: wasCancelled ? undefined : structured.envelope.data,
      })
      if (AgentTrace.isEnabled() && agentSessionInfo) {
        recordOrchestratorTurnTraceBestEffort(agentSessionInfo, {
          sessionID: agentSessionInfo.id,
          taskID,
          agentName: "orchestrator",
          kind: "orchestrator_wake_failure",
          error: wasCancelled ? abortReasonText : structured.message,
        })
      }
      if (
        wasCancelled &&
        agentSessionInfo &&
        executionInputMessageID &&
        (!promptCancellationReceipt || promptCancellationReceipt.inputMessageID === executionInputMessageID)
      ) {
        try {
          await publishSettledSessionTerminalStatus({
            session: agentSessionInfo,
            taskID,
            inputMessageID: executionInputMessageID,
            status: { type: "terminal", reason: "aborted", error: abortReasonText },
          })
        } catch (settlementError) {
          if (!(settlementError instanceof NotFoundError)) throw settlementError
        }
      }
      if (failedBeforeMessageMaterialized) {
        await settleOrchestratorStartupFailure({
          taskID,
          wakeID,
          session: agentSessionInfo,
          envelope: structured.envelope,
          taskError: structured.taskError,
        })
        return
      }
      if (agentSessionID) {
        if (error instanceof AgentRunError) {
          await recordOrchestratorSessionHardError({
            taskID,
            sessionID: agentSessionID,
            error,
          })
        } else if (wasCancelled) {
          // The Prompt and wake have independent controllers. Keep the
          // original cancellation reason in the interruption artifact;
          // the assistant Message retains its structured origin.
          await recordOrchestratorSessionErrorEnvelope({
            taskID,
            sessionID: agentSessionID,
            envelope: {
              errorName: "OrchestratorAborted",
              message: abortReasonText ?? "orchestrator aborted",
            },
            summaryPrefix: "Orchestrator aborted mid-prompt",
          })
        } else if (promptInFlight) {
          await recordOrchestratorSessionErrorEnvelope({
            taskID,
            sessionID: agentSessionID,
            envelope: structured.envelope,
            summaryPrefix: "Orchestrator prompt error",
          })
        }
      }
      // A non-abort provider/runtime failure has ended this physical
      // Orchestrator execution window. Internal LLM Activity retries are
      // already exhausted here; there is no remaining prompt owner and no
      // automatic wake. Persist terminal Session/Task truth and require an
      // explicit Retry to open another execution window.
      if (!wasCancelled) {
        try {
          await settleOrchestratorExecutionFailure({
            taskID,
            wakeID,
            session: agentSessionInfo,
            inputMessageID: executionInputMessageID,
            envelope: structured.envelope,
            taskError: structured.taskError,
          })
        } catch (settlementError) {
          if (!(settlementError instanceof NotFoundError)) throw settlementError
        }
      }
    } finally {
      if (!installedRuntimeContract) await schedulerMcpOwner?.close()
    }
  }
}
