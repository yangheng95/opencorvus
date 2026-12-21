import { NamedError } from "@opencorvus-ai/util/error"
import {
  DOOM_LOOP_THRESHOLD,
  REPEATED_CALL_SOFT_THRESHOLD,
  REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
  REPEATED_CALL_MAX_CYCLE_LENGTH,
  REPEATED_CALL_RUN_IDLE_MS,
  type RepeatedToolCallDecision as RepeatDecision,
  type ToolLoopState as LiveToolLoopState,
  observeRepeatedToolCallDetail,
  observeRepeatedToolCall,
  repeatedCallThreshold,
  evaluateRepeatedToolCall,
  MAX_MID_STREAM_TOOL_CONTINUATIONS,
} from "./repeated-tool-call"

export type RepeatedToolCallDecision = RepeatDecision

// Keep the existing wire error while identifying the failed stage at convergence.
export class ToolBatchTimeout extends NamedError.Unknown {}
export type ToolLoopState = LiveToolLoopState

export function createToolLoopState(sessionID: string): ToolLoopState {
  return { sessionID, calls: [] }
}

export const RepeatedCallTestHooks = {
  observeRepeatedToolCall,
  observeRepeatedToolCallDetail,
  evaluateRepeatedToolCall,
  repeatedCallThreshold,
  DOOM_LOOP_THRESHOLD,
  REPEATED_CALL_SOFT_THRESHOLD,
  REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
  REPEATED_CALL_MAX_CYCLE_LENGTH,
  REPEATED_CALL_RUN_IDLE_MS,
}

export const MidStreamContinuationTestHooks = {
  MAX_MID_STREAM_TOOL_CONTINUATIONS,
}

export function continuationRetention(input: {
  continuationIsSafe: boolean
  retainAssistantOnToolContinuation: boolean
  finishIncludesTool: boolean
  ownedContinuationDecision: boolean | undefined
}) {
  const toolContinuation =
    input.retainAssistantOnToolContinuation &&
    input.finishIncludesTool &&
    input.continuationIsSafe &&
    input.ownedContinuationDecision !== false
  const ownedContinuation = !toolContinuation && input.ownedContinuationDecision === true
  return {
    toolContinuation,
    ownedContinuation,
    retainAssistant: toolContinuation || ownedContinuation,
  }
}

export const ContinuationTestHooks = { continuationRetention }
