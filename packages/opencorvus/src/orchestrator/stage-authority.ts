/**
 * Orchestrator tools — AI SDK tool() definitions wrapping existing services.
 *
 * Created per-task via createExactOrchestratorTool({ taskID, toolID, ... }).
 * The taskID is captured in the closure — no global registry needed.
 */
import type { AgentDispatchAuthorityCommit } from "@/agent/runner"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { isHostRuntimeContextPart } from "@/session/runtime-context-part"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { Session } from "@/session"
import z from "zod"
import {
  dispatchAdapterContinuationPrompt,
  type DispatchAdapterExecutionContext,
} from "./dispatch-adapter-execution-context"
import { type TaskWithRootSession } from "./tool-execution-context"
import { controlTextSHA256, taskRequestSHA256, type TaskAuthorityAnchor } from "./dispatch-turn-projection"

export async function taskAuthorityAnchor(input: {
  task: TaskWithRootSession
  existingSessionID?: string
}): Promise<TaskAuthorityAnchor> {
  const base = {
    task_id: input.task.id,
    root_session_id: input.task.session_id,
    request_sha256: taskRequestSHA256(input.task.request),
  }
  if (!input.existingSessionID) {
    return {
      ...base,
      initial_control_text_parts: [],
    }
  }
  const descriptor = WorkerTurnDescriptor.latestForSession(input.existingSessionID)
  const authority = descriptor?.payload.dispatchTurn?.task_authority
  if (!descriptor || !authority) {
    throw new Error(`Continuation Session ${input.existingSessionID} has no persisted Task authority descriptor`)
  }
  if (
    authority.task_id !== base.task_id ||
    authority.root_session_id !== base.root_session_id ||
    authority.request_sha256 !== base.request_sha256
  ) {
    throw new Error(`Continuation Session ${input.existingSessionID} Task authority does not match the durable Task`)
  }
  if (!authority.initial_user_message_id || authority.initial_control_text_parts.length === 0) {
    throw new Error(`Continuation Session ${input.existingSessionID} has incomplete initial control-text authority`)
  }
  const messages = await Session.messages({ sessionID: input.existingSessionID })
  const initial = messages.find((message) => message.info.id === authority.initial_user_message_id)
  if (!initial) {
    throw new Error(`Continuation Session ${input.existingSessionID} is missing its authoritative initial user message`)
  }
  const actualTextParts = initial.parts.filter((part) => part.type === "text")
  const expectedPartIDs = new Set(authority.initial_control_text_parts.map((part) => part.part_id))
  const controlTextParts = actualTextParts.filter(
    (part) => expectedPartIDs.has(part.id) || !isHostRuntimeContextPart(part),
  )
  if (
    controlTextParts.length !== authority.initial_control_text_parts.length ||
    controlTextParts.some((part) => !expectedPartIDs.has(part.id))
  ) {
    throw new Error(
      `Continuation Session ${input.existingSessionID} initial control-text Part set does not match persisted authority`,
    )
  }
  for (const control of authority.initial_control_text_parts) {
    const part = initial.parts.find((candidate) => candidate.id === control.part_id)
    if (!part || part.type !== "text" || controlTextSHA256(part.text) !== control.text_sha256) {
      throw new Error(
        `Continuation Session ${input.existingSessionID} control-text authority ${control.part_id} does not match persisted content`,
      )
    }
  }
  return authority
}

export function buildAgentContextSections(
  entries: Array<{
    title: string
    body: string | undefined
  }>,
): string[] {
  return entries.flatMap((entry) => {
    const body = entry.body?.trim()
    return body ? [`## ${entry.title}\n\n${body}`] : []
  })
}

export const FactCheckStageInputSchema = z
  .object({
    target_session_id: z.string().min(1),
    target_agent: z.string().min(1),
    reason: z.string().min(10),
    target_message_id: z.string().min(1),
    target_message_content_hash: z.string().min(1),
  })
  .strict()

export async function resolveFactCheckTargetScope(input: {
  taskID: string
  targetSessionID: string
  targetMessageID: string
  assertedTargetAgent?: string
}): Promise<{ targetAgent: string; targetMessageID: string; targetMessageContentHash: string } | { error: string }> {
  const owningTaskID = taskIDForSession(input.targetSessionID)
  if (owningTaskID !== input.taskID) {
    return {
      error:
        owningTaskID === undefined
          ? `target_session_id ${input.targetSessionID} is not owned by any task.`
          : `target_session_id ${input.targetSessionID} belongs to task ${owningTaskID}, not current task ${input.taskID}.`,
    }
  }
  const session = await Session.get(input.targetSessionID)
  const snapshot = await Session.snapshotAssistantMessage({
    sessionID: input.targetSessionID,
    messageID: input.targetMessageID,
  })
  if (!snapshot.finished) {
    return {
      error:
        `target_message_id ${input.targetMessageID} is not a completed assistant message in ` +
        `${input.targetSessionID} (reason=${snapshot.reason}).` +
        ("error" in snapshot ? ` ${snapshot.error}` : ""),
    }
  }
  const descriptor = snapshot.workerTurnDescriptor
  if (descriptor.payload.lifecycle.taskID !== input.taskID) {
    return { error: `target message descriptor ${descriptor.id} does not belong to task ${input.taskID}.` }
  }
  const targetAgent = snapshot.agentID
  if (descriptor.payload.identity.agentID !== targetAgent) {
    return {
      error:
        `target assistant identity mismatch for ${input.targetSessionID}: message agent ${targetAgent}, ` +
        `descriptor agent ${descriptor.payload.identity.agentID}.`,
    }
  }
  if (descriptor.payload.identity.sessionKind !== session.kind) {
    return {
      error:
        `target session template mismatch for ${input.targetSessionID}: session kind ${session.kind}, ` +
        `descriptor session kind ${descriptor.payload.identity.sessionKind}.`,
    }
  }
  // Fact-check binds immutable terminal output through durable descriptor evidence;
  // process-local runtime contracts belong to live continuation and disappear on restart.
  const asserted = input.assertedTargetAgent?.trim()
  if (asserted && asserted !== targetAgent) {
    return {
      error:
        `target_agent mismatch for ${input.targetSessionID}: caller asserted ${asserted}, ` +
        `but the terminal assistant identity is ${targetAgent}.`,
    }
  }
  return {
    targetAgent,
    targetMessageID: snapshot.messageID,
    targetMessageContentHash: snapshot.contentHash,
  }
}

/** Shared session and member authority for specialized dispatch stages. */
export function stageDispatchBinding(execution: DispatchAdapterExecutionContext) {
  return {
    agentID: execution.agentID,
    packageRevision: execution.projectedAgent.packageRevision,
    workScope: execution.workScope,
    newSessionID: execution.newSessionID,
    existingSessionID: execution.existingSessionID,
    continuationPrompt: dispatchAdapterContinuationPrompt(execution),
    dispatchTurn: execution.dispatch.turn,
    teamCharter: execution.dispatch.teamCharter,
    signal: execution.signal,
    onSessionCreated: async (sessionID: string) => {
      execution.dispatch.observeSession(sessionID)
    },
    onDispatchAuthorityCommit: ((sessionID, descriptor) =>
      execution.dispatch.commitSession(sessionID, descriptor)) as AgentDispatchAuthorityCommit,
  }
}
