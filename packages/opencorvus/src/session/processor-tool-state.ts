import path from "node:path"
import { Message } from "./message"
import { NotFoundError } from "@/storage/db"
import { MessageStore } from "./message-store"
import { Identifier } from "@/id/id"
import { Session } from "."
import { Snapshot } from "@/snapshot"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { Bus } from "@/bus"
import { SessionStatus } from "./status"
import { isSelfCommittedCompletionTool, isSelfCommittedToolMetadata } from "@/tool/execution-mode"
import {
  ToolPersistenceConvergenceFailure,
  sameFailureOccurrence,
  type FailureOccurrenceAnchor,
  type ToolFailureCause,
} from "./tool-failure-cause"
import { toolResultControl, type ToolResultControl } from "./tool-result-control"
import { createToolExecutionBatchMonitor, type ToolExecutionBatchMonitor } from "@/runtime/tool-pipeline"
import { type McpAppToolLifecycleController } from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence } from "@/tool/result-attachment-materialization"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { persistMessageSources } from "./source-persistence"
import { type CanonicalToolResult } from "./tool-result-normalization"
import { recoverCompletedToolResult } from "./tool-result-recovery"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { canonicalToolPartTimeCreated } from "./tool-part-facts"
import type { SessionProcessor } from "./processor"
import { ProcessorConvergenceError, log } from "./processor-parts"

export const CHECKPOINT_OWNED_MUTATING_TOOLS = new Set(["write", "edit", "apply_patch"])
const PRE_EXECUTION_REJECTION_ERROR_NAMES = new Set([
  "PermissionRejectedError",
  "PermissionCorrectedError",
  "DeclarativeHookBlockedError",
  "RepeatedToolCallSoftWarningError",
  "RepeatedToolCallHardBreakerError",
  "AI_InvalidToolInputError",
  "ToolInputValidationError",
])

export function isUncheckpointedWorkspaceMutatingToolPart(
  part: Pick<Message.ToolPart, "tool" | "state">,
): boolean {
  if (CHECKPOINT_OWNED_MUTATING_TOOLS.has(part.tool)) return false
  if (part.state.status === "pending") return false
  if (isWorkspaceReadOnlyBuiltin(part.tool, part.state.input)) return false
  if (part.state.status === "error" && PRE_EXECUTION_REJECTION_ERROR_NAMES.has(part.state.failure.name)) {
    return false
  }
  return true
}

export function createProcessorToolState(input: Parameters<typeof SessionProcessor.create>[0]) {
  const statusOwner = { promptGenerationOwner: input.promptGenerationOwner ?? input.abort }
  const withWrites = Session.processorWrites(input.sessionID, statusOwner.promptGenerationOwner)
  // Scope prompt-generation write authority strictly to direct Session persistence
  // mutations so tool executions, detached workers, LLM streams, and Bus subscribers
  // never inherit this turn's AsyncLocalStorage generation across turns.
  const processorSession = {
    updatePart: (...args: Parameters<typeof Session.updatePart>) =>
      withWrites(() => Session.updatePart(...args)),
    updatePartWithSignal: (...args: Parameters<typeof Session.updatePartWithSignal>) =>
      withWrites(() => Session.updatePartWithSignal(...args)),
    removePart: (...args: Parameters<typeof Session.removePart>) =>
      withWrites(() => Session.removePart(...args)),
    persistCompletedToolResult: (...args: Parameters<typeof Session.persistCompletedToolResult>) =>
      withWrites(() => Session.persistCompletedToolResult(...args)),
    persistMessageSources: (...args: Parameters<typeof persistMessageSources>) =>
      withWrites(() => persistMessageSources(...args)),
    updateMessage: (...args: Parameters<typeof Session.updateMessage>) =>
      withWrites(() => Session.updateMessage(...args)),
    publishCompactionCheckpoint: (...args: Parameters<typeof Session.publishCompactionCheckpoint>) =>
      withWrites(() => Session.publishCompactionCheckpoint(...args)),
    persistMessageWithCommitInTransaction: (
      ...args: Parameters<typeof Session.persistMessageWithCommitInTransaction>
    ) => withWrites(() => Session.persistMessageWithCommitInTransaction(...args)),
  }

  const activeToolParts = new Map<string, Message.ToolPart>()
  const mcpAppToolLifecycles = new Map<string, McpAppToolLifecycleController>()
  const mcpAppCalls = new Map<string, McpAppToolLifecycleController>()
  const toolPartLocks = new Map<string, Promise<void>>()
  const toolPauseOwner = (toolCallID: string) => `tool-call:${toolCallID}`
  let activeBatchMonitor: ToolExecutionBatchMonitor | undefined

  const withToolPartLock = async <T>(toolCallID: string, fn: () => Promise<T>): Promise<T> => {
    const previous = toolPartLocks.get(toolCallID)
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    toolPartLocks.set(toolCallID, current)
    try {
      if (previous) await previous.catch(() => {})
      return await fn()
    } finally {
      release()
      if (toolPartLocks.get(toolCallID) === current) toolPartLocks.delete(toolCallID)
    }
  }

  // A Provider input draft is live transport, not an admitted Tool request.
  // Publish a complete snapshot so a new subscriber can render it without
  // reconstructing an unpersisted Part from orphan incremental deltas.
  const publishToolInputDraft = async (part: Message.ToolPart, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (part.state.status !== "pending") return
    await Bus.publish(
      Message.Event.PartUpdated,
      {
        orderKey: timelineMessageOrderKey({ info: input.assistantMessage }),
        part: {
          ...part,
          orderKey: timelinePartOrderKey({
            id: part.id,
            timeCreated: canonicalToolPartTimeCreated(input.assistantMessage.time.created, part.state.time.start),
          }),
        },
      },
      { signal },
    )
    signal?.throwIfAborted()
  }
  const retireToolInputDraft = async (part: Message.ToolPart | undefined) => {
    if (part?.state.status !== "pending") return
    await Bus.publish(
      Message.Event.PartRemoved,
      {
        sessionID: part.sessionID,
        messageID: part.messageID,
        partID: part.id,
        partType: "tool",
      },
    )
  }

  // Completed calls leave the active map. A redelivery must reuse the durable
  // Part for this message and call ID to preserve the provider's result pairing.
  const persistedToolPart = (callID: string) =>
    MessageStore.toolPartByCall({ sessionID: input.sessionID, messageID: input.assistantMessage.id, callID })
  const priorToolPart = (callID: string) => activeToolParts.get(callID) ?? persistedToolPart(callID)

  // A concurrent owner may have finalized this exact request while execution
  // was being admitted. Drafts still live only in the current processor.
  const openPartForFailure = (callID: string) => {
    const active = activeToolParts.get(callID)
    if (active?.state.status === "pending") return active
    const stored = persistedToolPart(callID)
    if (active && stored?.id !== active.id) throw new Error(`Tool request changed for call ${callID}`)
    if (stored?.state.status === "running") return stored
    activeToolParts.delete(callID)
  }

  const preserveSelfCommittedToolPart = (
    part: Message.ToolPart | undefined,
    toolName: string,
    toolInput?: unknown,
    toolDef?: object,
  ): Message.ToolPart | undefined => {
    if (!part || part.state.status !== "completed") return undefined
    const partSelfCommitted = isSelfCommittedToolMetadata(part.state.metadata)
    const toolSelfCommitted = isSelfCommittedCompletionTool(toolDef)
    if (!partSelfCommitted && !toolSelfCommitted) return undefined
    if (part.tool !== toolName) {
      throw new Error(`Self-committed Tool call ${part.callID} changed Tool identity from ${part.tool} to ${toolName}.`)
    }
    if (
      toolInput !== undefined &&
      canonicalJSONValue(part.state.input) !== canonicalJSONValue(cloneToolInputForPersistence(toolInput))
    ) {
      throw new Error(`Self-committed Tool call ${part.callID} changed persisted input during replay.`)
    }
    return part
  }

  const confirmSelfCommittedCompletion = (
    part: Message.ToolPart,
    value: {
      input?: unknown
      output: { output: string; title: string; metadata: Record<string, unknown> }
    },
    toolDef?: object,
  ): boolean => {
    if (part.state.status !== "completed") return false
    if (!isSelfCommittedToolMetadata(part.state.metadata) && !isSelfCommittedCompletionTool(toolDef)) return false
    const resolvedInput = value.input === undefined ? part.state.input : cloneToolInputForPersistence(value.input)
    if (
      canonicalJSONValue(part.state.input) !== canonicalJSONValue(resolvedInput) ||
      part.state.output !== value.output.output ||
      part.state.title !== value.output.title ||
      canonicalJSONValue(part.state.metadata) !== canonicalJSONValue(value.output.metadata)
    ) {
      throw new Error(`Self-committed Tool call ${part.callID} replay result changed after its CAS completion.`)
    }
    return true
  }

  const openToolParts = () =>
    MessageStore.openToolParts({ sessionID: input.sessionID, messageID: input.assistantMessage.id })

  const toolStartTime = (part: Message.ToolPart): number => part.state.time.start
  const failToolPart = async (part: Message.ToolPart, failure: ToolFailureCause): Promise<void> => {
    if (await recoverCompletedToolResult(part)) {
      activeToolParts.delete(part.callID)
      return
    }
    const start = toolStartTime(part)
    await processorSession.updatePart({
      ...part,
      state: {
        status: "error",
        input: part.state.input,
        failure,
        time: Message.completedToolTime(start),
      },
    })
    activeToolParts.delete(part.callID)
  }

  const convergeOpenToolParts = async (
    failure: ToolFailureCause,
    occurrence: FailureOccurrenceAnchor,
  ): Promise<ProcessorConvergenceError | undefined> => {
    let parts: Message.ToolPart[]
    try {
      parts = openToolParts()
    } catch (error) {
      return new ProcessorConvergenceError(
        ToolPersistenceConvergenceFailure.parse({
          failure_occurrence: occurrence,
          unconverged_part_ids: [],
          write_errors: [],
          inspection_error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        }),
      )
    }
    const writeErrors: Array<{ part_id: string; message: string }> = []
    for (const part of parts) {
      try {
        await failToolPart(part, failure)
      } catch (error) {
        writeErrors.push({
          part_id: part.id,
          message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        })
      }
    }
    let persisted: Message.Part[]
    try {
      persisted = await MessageStore.parts(input.assistantMessage.id)
    } catch (error) {
      return new ProcessorConvergenceError(
        ToolPersistenceConvergenceFailure.parse({
          failure_occurrence: occurrence,
          unconverged_part_ids: [],
          write_errors: writeErrors,
          inspection_error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        }),
      )
    }
    const byID = new Map(persisted.map((part) => [part.id, part]))
    const unconverged = parts.filter((part) => {
      const stored = byID.get(part.id)
      if (stored?.type !== "tool") return true
      if (stored.state.status === "completed") return false
      if (stored.state.status !== "error") return true
      const storedOccurrence = stored.state.failure.data?.failure_occurrence as FailureOccurrenceAnchor | undefined
      return !storedOccurrence || !sameFailureOccurrence(storedOccurrence, occurrence)
    })
    for (const part of parts) {
      if (!unconverged.some((candidate) => candidate.id === part.id)) activeToolParts.delete(part.callID)
    }
    if (writeErrors.length === 0 && unconverged.length === 0) return
    return new ProcessorConvergenceError(
      ToolPersistenceConvergenceFailure.parse({
        failure_occurrence: occurrence,
        unconverged_part_ids: unconverged.map((part) => part.id),
        write_errors: writeErrors,
      }),
    )
  }

  /**
   * Remove one attempt-created Part during rollback, treating an
   * already-absent Part as done. Convergence discard and retry cleanup can
   * both roll back the same draft (luna9: the second removal's NotFoundError
   * killed the retry itself, and the session died silently 15 minutes into a
   * recoverable stall), and an absent Part is exactly the state rollback
   * seeks. Any other failure still propagates.
   */
  const removeAttemptPart = async (input: { sessionID: string; messageID: string; partID: string }) => {
    try {
      await processorSession.removePart(input)
    } catch (error) {
      if (NotFoundError.isInstance(error)) {
        log.warn("attempt part rollback found the part already removed", {
          sessionID: input.sessionID,
          messageID: input.messageID,
          partID: input.partID,
        })
        return
      }
      throw error
    }
  }

  const discardToolInputDraft = async (part: Message.ToolPart, reason: string): Promise<void> => {
    if (part.state.status !== "pending") {
      throw new Error(`Tool input draft ${part.id} is ${part.state.status}, not pending`)
    }
    const lifecycle = mcpAppCalls.get(part.callID)
    if (lifecycle) {
      await lifecycle.cancel(part.callID, part.state.input as Record<string, unknown>, reason)
      mcpAppCalls.delete(part.callID)
    }
    await retireToolInputDraft(part)
    activeToolParts.delete(part.callID)
  }

  const discardPendingToolInputDrafts = async (reason: string): Promise<void> => {
    const drafts = [...activeToolParts.values()].filter((part) => part.state.status === "pending")
    for (const draft of drafts) await discardToolInputDraft(draft, reason)
  }

  const completeToolPart = async (
    value: {
      toolCallId: string
      input?: unknown
      output: CanonicalToolResult
      signal?: AbortSignal
    },
    onPartCreated: (partID: string) => void = () => {},
    toolDef?: object,
  ): Promise<ToolResultControl | undefined> => {
    const { metadata, attachments, display, sources } = value.output
    const control = toolResultControl(metadata)
    await withToolPartLock(value.toolCallId, async () => {
      const persisted = persistedToolPart(value.toolCallId)
      const persistedSelfCommitted =
        persisted?.state.status === "completed" &&
        (isSelfCommittedToolMetadata(persisted.state.metadata) || isSelfCommittedCompletionTool(toolDef))
      const match = persistedSelfCommitted ? persisted : (activeToolParts.get(value.toolCallId) ?? persisted)
      if (match && confirmSelfCommittedCompletion(match, value, toolDef)) {
        // Replays skip the result writer that validates fresh source payloads.
        if (Array.isArray(sources)) for (const source of sources) Message.SourcePayload.parse(source)
        activeToolParts.delete(value.toolCallId)
        return
      }
      if (!match || (match.state.status !== "running" && match.state.status !== "pending")) {
        throw new Error(`Open ToolPart not found for Tool call ${value.toolCallId}`)
      }
      const resolvedInput = value.input === undefined ? match.state.input : cloneToolInputForPersistence(value.input)
      const completed = await processorSession.persistCompletedToolResult({
        tool: { ...match, state: {
          status: "completed",
          input: resolvedInput,
          output: value.output.output,
          metadata,
          title: value.output.title,
          time: Message.completedToolTime(toolStartTime(match)),
          attachments: Array.isArray(attachments) ? attachments : undefined,
        } },
        publications: value.output.publications,
        mcpAppResult: mcpAppToolLifecycles.has(match.tool) ? value.output : undefined,
        signal: value.signal ?? input.abort,
        display: Array.isArray(display) ? display : undefined,
        sources: Array.isArray(sources) ? sources : undefined,
      })
      activeToolParts.delete(value.toolCallId)
      for (const part of completed.parts) onPartCreated(part.id)
    })
    mcpAppCalls.delete(value.toolCallId)
    return control
  }

  let pendingSnapshot: { before: string; after?: string } | undefined
  let stepSnapshotPromise: Promise<void> | undefined

  let stepExecutedUncheckpointedMutation = false

  function beginToolBatch(idleMs: number) {
    stepExecutedUncheckpointedMutation = false
    const monitor = createToolExecutionBatchMonitor({
      idleMs,
      signal: input.abort,
      publishActivityMonitor: activity => SessionStatus.registerActivityMonitor(input.sessionID, activity),
    })
    activeBatchMonitor = monitor
    return monitor
  }

  function endToolBatch(monitor: ToolExecutionBatchMonitor) {
    if (activeBatchMonitor === monitor) {
      activeBatchMonitor = undefined
      stepSnapshotPromise = undefined
    }
    monitor.dispose()
  }

  function observeWorkspaceAccess(tool: string, args: unknown) {
    if (!activeBatchMonitor) return
    if (mcpAppToolLifecycles.has(tool) || !isWorkspaceReadOnlyBuiltin(tool, args)) {
      return stepSnapshotPromise ??= captureStepStart(activeBatchMonitor.signal)
    }
  }

  function recordWorkspaceToolOutcome(tool: string, args: unknown, outcome: "completed" | "error", error?: unknown) {
    if (!mcpAppToolLifecycles.has(tool) && isWorkspaceReadOnlyBuiltin(tool, args)) return
    if (CHECKPOINT_OWNED_MUTATING_TOOLS.has(tool)) return
    if (outcome === "error" && error instanceof Error && PRE_EXECUTION_REJECTION_ERROR_NAMES.has(error.name)) return
    stepExecutedUncheckpointedMutation = true
  }

  async function captureStepStart(signal: AbortSignal) {
    signal.throwIfAborted()
    const before = await Snapshot.track()
    signal.throwIfAborted()
    if (before) pendingSnapshot = { before }
  }

  async function captureStepEnd() {
    if (!pendingSnapshot) return
    const { before } = pendingSnapshot
    // A failed capture must not be replaced by a later view of the worktree.
    pendingSnapshot = undefined
    const after = await Snapshot.trackRequired()
    pendingSnapshot = { before, after }
    return after
  }

  async function publishSnapshotPatch() {
    const step = pendingSnapshot
    const hadUncheckpointed = stepExecutedUncheckpointedMutation
    pendingSnapshot = undefined
    stepExecutedUncheckpointedMutation = false
    if (!step) return false
    const committed = await FileCheckpoints.forMessages(input.sessionID, new Set([input.assistantMessage.id]))
    const ownedFileKeys = new Set<string>()
    for (const record of committed) {
      for (const file of record.files) {
        ownedFileKeys.add(Filesystem.normalizeForCompare(path.resolve(file.filePath)))
      }
    }
    if (ownedFileKeys.size === 0 && !hadUncheckpointed) return false
    const patch = await Snapshot.patch(step.before, step.after)
    Snapshot.assertPatchEvidenceIntegrity(patch)
    const worktree = ProjectInstanceContext.use().worktree
    const files: string[] = []
    const uncheckpointedFiles: string[] = []
    for (const file of patch.files) {
      const resolved = path.resolve(worktree, file)
      if (ownedFileKeys.has(Filesystem.normalizeForCompare(resolved))) {
        files.push(file)
      } else if (hadUncheckpointed) {
        uncheckpointedFiles.push(file)
      }
    }
    if (!files.length && !uncheckpointedFiles.length) return false
    await processorSession.updatePart({
      id: Identifier.ascending("part"),
      messageID: input.assistantMessage.id,
      sessionID: input.sessionID,
      type: "patch",
      hash: patch.hash,
      files,
      ...(uncheckpointedFiles.length ? { uncheckpointedFiles } : {}),
    })
    return true
  }

  return {
    statusOwner,
    processorSession,
    activeToolParts,
    mcpAppToolLifecycles,
    mcpAppCalls,
    toolPauseOwner,
    withToolPartLock,
    publishToolInputDraft,
    retireToolInputDraft,
    persistedToolPart,
    priorToolPart,
    openPartForFailure,
    preserveSelfCommittedToolPart,
    openToolParts,
    toolStartTime,
    failToolPart,
    convergeOpenToolParts,
    removeAttemptPart,
    discardToolInputDraft,
    discardPendingToolInputDrafts,
    completeToolPart,
    beginToolBatch,
    endToolBatch,
    observeWorkspaceAccess,
    recordWorkspaceToolOutcome,
    captureStepEnd,
    publishSnapshotPatch,
    get activeBatchMonitor() { return activeBatchMonitor },
    get hasPendingSnapshot() { return pendingSnapshot !== undefined },
  }
}
