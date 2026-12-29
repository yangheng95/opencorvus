import { processorToolAccess, type ProcessorInput } from "./processor-tool-access"
import { SessionEventLog } from "./event-log"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { Message } from "./message"
import { isExecutionCancellationError, isOperatorSessionStop } from "./prompt/cancellation"
import { Database } from "@/storage/db"
import { continuationSource, hasPersistedAssistantDeliveryEvidence } from "./completed-reply"
import type { CompactionCheck } from "@/runtime/agent-loop"
import { Identifier } from "@/id/id"
import { Session } from "."
import { Bus } from "@/bus"
import { sessionLifecycleOrderKey } from "./status"
import { LLM } from "./llm"
import { failureOccurrenceAnchor, toolFailureCauseFromUnknown, type ProcessorObservationFailure } from "./tool-failure-cause"
import * as continuation from "./processor-continuation"
import * as parts from "./processor-parts"
import { consumeMidStreamToolContinuation } from "./repeated-tool-call"
import { createProcessorToolState } from "./processor-tool-state"
import { runProviderStep, type ProviderStepState } from "./processor-provider-step"

const { continuationRetention } = continuation
const { log } = parts
export namespace SessionProcessor {
  export type RepeatedToolCallDecision = continuation.RepeatedToolCallDecision
  export type ToolLoopState = continuation.ToolLoopState
  export const createToolLoopState = continuation.createToolLoopState
  export const RepeatedCallTestHooks = continuation.RepeatedCallTestHooks
  export const MidStreamContinuationTestHooks = continuation.MidStreamContinuationTestHooks
  export const ContinuationTestHooks = continuation.ContinuationTestHooks

  export const ProcessorLostPartsError = parts.ProcessorLostPartsError
  export type ProcessorLostPartsError = parts.ProcessorLostPartsError
  export const ProcessorUnsafeRetryError = parts.ProcessorUnsafeRetryError
  export type ProcessorUnsafeRetryError = parts.ProcessorUnsafeRetryError
  export const ProcessorConvergenceError = parts.ProcessorConvergenceError
  export type ProcessorConvergenceError = parts.ProcessorConvergenceError

  export type Info = Awaited<ReturnType<typeof create>>

  export function create(input: ProcessorInput) {
    const toolState = createProcessorToolState(input)
    const { processorSession, openToolParts, failToolPart, discardPendingToolInputDrafts, publishSnapshotPatch } = toolState
    const toolLoop = input.toolLoop ?? createToolLoopState(input.sessionID)
    if (toolLoop.sessionID !== input.sessionID) throw new Error("Tool loop belongs to another session")
    const state: ProviderStepState = {
      needsCompaction: false,
      parkAfterToolResult: false,
      // The continuation budget lives across provider steps and retries.
      consumeContinuation: userMessageID => consumeMidStreamToolContinuation(toolLoop, userMessageID),
    }
    function recordFailure(error: NonNullable<Message.Assistant["error"]>) {
      const occurrence = failureOccurrenceAnchor({
        sessionID: input.sessionID,
        assistantMessageID: input.assistantMessage.id,
        error,
      })
      input.assistantMessage.error = error
      input.assistantMessage.failureOccurrence = occurrence
      input.assistantMessage.finish = "error"
      return occurrence
    }
    const observationFailures: ProcessorObservationFailure[] = []

    const result = {
      get message() {
        return input.assistantMessage
      },
      ...processorToolAccess(input, toolState, () => state.activePhase1ToolAdmission),
      async process(
        streamInput: LLM.StreamInput,
        options?: {
          beforeRequest: (request: LLM.PreparedRequest) => Promise<boolean>
          beforeCompaction?: CompactionCheck
          admit?: () => Promise<void>
          visibleCalendar?: string
        },
      ) {
        log.info("process")
        state.needsCompaction = false
        const { requestDeferred, closeOpenParts, midStreamTransientResume } = await runProviderStep(
          input, toolState, toolLoop, state, recordFailure, streamInput, options,
        )
        const { convergenceFailure, parkAfterToolResult, coordinationHandoff } = state
        // Preparation can yield to compaction without inventing a completed
        // model response or sealing the owning Task's accepted source.
        if (requestDeferred && !input.assistantMessage.error) return "deferred"
        await closeOpenParts()
        if (toolState.hasPendingSnapshot) {
          try {
            await publishSnapshotPatch()
          } catch (e) {
            const patchError = Message.fromError(e, { providerID: input.model.providerID })
            if (input.assistantMessage.error) {
              log.error("snapshot patch observation failed after the primary assistant failure", {
                sessionID: input.sessionID,
                assistantMessageID: input.assistantMessage.id,
                primaryError: input.assistantMessage.error.name,
                patchError: patchError.name,
              })
              observationFailures.push({
                phase: "snapshot_patch",
                message: typeof patchError.data.message === "string" ? patchError.data.message : patchError.name,
              })
              input.assistantMessage.observationFailures = observationFailures
            } else {
              recordFailure(patchError)
            }
          }
        }
        // `tool-input-start` / `tool-input-delta` are draft stream material.
        // Only `tool-call` crosses validation and execution. A provider may
        // abandon one draft call id and later complete another inside the
        // same stream, so converge never-executed drafts before enforcing
        // the strict running-tool invariant below.
        if (!convergenceFailure) {
          await discardPendingToolInputDrafts("Provider stream ended before validated tool input")
          const lostParts = openToolParts()
          if (lostParts.length > 0) {
            const error = new ProcessorLostPartsError(lostParts.map((part) => part.id))
            const failure = toolFailureCauseFromUnknown({
              error,
              originSite: "session.processor.lost-open-tool-parts",
              classification: "processor-contract",
              kind: "lost-open-tool-parts",
              data: { partIDs: error.partIDs },
            })
            for (const part of lostParts) await failToolPart(part, failure)
            throw error
          }
        }
        if (state.needsCompaction && options?.beforeCompaction) {
          const failure = await options.beforeCompaction(input.assistantMessage.error)
          if (failure) {
            state.needsCompaction = false
            if (!input.assistantMessage.error) recordFailure(failure)
          }
        }
        input.assistantMessage.finish ??= "stop"
        const continuationIsSafe =
          !input.assistantMessage.failureOccurrence &&
          !parkAfterToolResult &&
          !coordinationHandoff &&
          !input.assistantMessage.error
        const ownedContinuationDecision =
          continuationIsSafe && input.retainAssistantForNextProviderStep !== undefined
            ? await input.retainAssistantForNextProviderStep(input.assistantMessage)
            : undefined
        const retainAssistantForNextProviderStep = continuationRetention({
          continuationIsSafe,
          retainAssistantOnToolContinuation: input.retainAssistantOnToolContinuation === true,
          finishIncludesTool: input.assistantMessage.finish.includes("tool"),
          ownedContinuationDecision,
        }).retainAssistant
        const completedOwnerBoundary =
          !retainAssistantForNextProviderStep && input.stopAfterAssistantCompletion === true
        if (!retainAssistantForNextProviderStep) {
          const committedToolControl = parkAfterToolResult || !!coordinationHandoff
          if (
            !input.assistantMessage.error &&
            !input.assistantMessage.summary &&
            input.assistantMessage.author !== "compaction" &&
            !input.abort.aborted &&
            !committedToolControl &&
            !input.assistantMessage.finish.includes("tool") &&
            !hasPersistedAssistantDeliveryEvidence(input.assistantMessage)
          ) {
            recordFailure(
              new Message.APIError({
                message: "Provider returned an empty response with no visible text, tool calls, or deliverables.",
                isRetryable: true,
                metadata: { code: "empty_response" },
              }).toObject(),
            )
          }
          let continuation = await input.beforeAssistantCompletion?.(input.assistantMessage, committedToolControl)
          // Stop hooks can outlive the stream. A direct stop before the immutable
          // reply commit still owns this input, unless a control already settled it.
          const cancellation = input.abort.reason
          if (
            !completedOwnerBoundary &&
            !committedToolControl &&
            !input.assistantMessage.error &&
            !input.assistantMessage.summary &&
            isExecutionCancellationError(cancellation) &&
            isOperatorSessionStop(cancellation.origin, input.sessionID)
          ) {
            recordFailure(Message.fromError(cancellation, { providerID: input.model.providerID }))
            continuation = undefined
          }
          input.assistantMessage.time.completed = Date.now()
          if (continuation) {
            const source = continuation.info.role === "user" && continuationSource(continuation.info)
            if (
              !source ||
              source.assistantID !== input.assistantMessage.id ||
              continuation.info.sessionID !== input.sessionID ||
              !Message.acceptsInputMessage(input.assistantMessage, source.inputID)
            ) {
              throw new Error(`Continuation does not belong to assistant ${input.assistantMessage.id}`)
            }
            // The physical step is complete. Only a committed owner boundary
            // or Tool control also settles its own activation before continuation.
            if (!completedOwnerBoundary && !committedToolControl) delete input.assistantMessage.finish
            Database.immediateTransaction(() => {
              processorSession.persistMessageWithCommitInTransaction(
                { info: input.assistantMessage, parts: [] },
                () => undefined,
              )
              processorSession.persistMessageWithCommitInTransaction(continuation, () => undefined)
            })
            toolLoop.calls.length = 0
            toolLoop.continuation = undefined
            return "restart"
          }
          if (input.assistantMessage.summary && input.compactionCheckpoint) {
            const {
              controlAttempt,
              ...checkpoint
            }: Omit<Message.CompactionPart, "id"> & { controlAttempt?: Session.CompactionControlAttempt } =
              input.compactionCheckpoint
            await processorSession.publishCompactionCheckpoint({
              controlAttempt,
              info: input.assistantMessage,
              part: { ...checkpoint, id: Identifier.ascending("part") },
            })
          } else {
            if (
              !input.assistantMessage.error &&
              !input.assistantMessage.summary &&
              !GenomeTreeCache.currentPin()?.replayRunID &&
              SessionEventLog.list(input.sessionID, {
                kinds: ["session_control"],
                controlKind: "rsi_workspace",
                limit: 1,
              }).length > 0 &&
              !SessionEventLog.list(input.sessionID, {
                kinds: ["session_control"],
                controlKind: "rsi_workspace_final",
                refID: input.assistantMessage.id,
                limit: 1,
              }).length
            ) {
              try {
                const [{ Snapshot }, { freezeTree }] = await Promise.all([
                  import("@/snapshot"),
                  import("@/snapshot/materialize"),
                ])
                const tree = await Snapshot.track()
                if (tree) {
                  const workspace = await freezeTree(
                    tree,
                    input.assistantMessage.id,
                    AbortSignal.timeout(10_000),
                  )
                  SessionEventLog.append({
                    sessionID: input.sessionID,
                    kind: "session_control",
                    refID: input.assistantMessage.id,
                    payload: { control_kind: "rsi_workspace_final", workspace },
                  })
                }
              } catch (snapshotError) {
                log.warn("failed to capture terminal rsi workspace snapshot", {
                  sessionID: input.sessionID,
                  assistantMessageID: input.assistantMessage.id,
                  error: snapshotError instanceof Error ? snapshotError.message : String(snapshotError),
                })
              }
            }
            // Stamp completion immediately before durable commit so assistant_turn
            // completion time stays monotonic with any preceding rsi_workspace_final.
            input.assistantMessage.time.completed = Date.now()
            await processorSession.updateMessage(input.assistantMessage)
          }
        }
        const { failureOccurrence } = input.assistantMessage
        if (failureOccurrence && input.assistantMessage.error) {
          await Bus.publish(Session.Event.Error, {
            sessionID: input.assistantMessage.sessionID,
            orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
            streamRequest: LLM.streamRequestIdentity(streamInput),
            error: input.assistantMessage.error,
            failureOccurrence,
            ...(convergenceFailure ? { convergenceFailure } : {}),
            ...(observationFailures.length > 0 ? { observationFailures } : {}),
          })
        } else if (!retainAssistantForNextProviderStep && input.assistantMessage.error) {
          await Bus.publish(Session.Event.Error, {
            sessionID: input.assistantMessage.sessionID,
            orderKey: sessionLifecycleOrderKey(input.assistantMessage.sessionID),
            streamRequest: LLM.streamRequestIdentity(streamInput),
            error: input.assistantMessage.error,
          })
        }
        // Only a real stop ends the run. Completing one assistant message does
        // not: in the observed loop every iteration was its own completed
        // message, so resetting here would make the bound unreachable.
        const stopping =
          completedOwnerBoundary ||
          state.needsCompaction ||
          parkAfterToolResult ||
          coordinationHandoff ||
          !!input.assistantMessage.error
        if (stopping) toolLoop.calls.length = 0
        if (stopping || !midStreamTransientResume) toolLoop.continuation = undefined
        if (state.needsCompaction) return "compact"
        if (completedOwnerBoundary) return "stop"
        if (parkAfterToolResult) return "stop"
        if (coordinationHandoff) return "stop"
        if (input.assistantMessage.error) return "stop"
        return "continue"
      },
    }
    return result
  }
}
