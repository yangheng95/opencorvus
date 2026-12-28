import { isDeepStrictEqual } from "node:util"
import { NamedError } from "@opencorvus-ai/util/error"
import { ProviderError } from "@/provider/error"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Plugin } from "@/plugin"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { InstructionPrompt } from "@/session/instruction"
import type { CanonicalToolResult } from "@/session/tool-result-normalization"
import { assertToolResultControlPreserved, toolResultControl } from "@/session/tool-result-control"
import type { McpAppToolLifecycleController } from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence, materializeToolResultInlineAttachments } from "@/tool/result-attachment-materialization"
import { findNextInlineBase64DataUrl } from "@/util/inline-base64"
import { Log } from "@/util/log"
import { toolFailureText } from "./diagnostic-value"

const log = Log.create({ service: "tool.dispatcher" })

const NON_ENRICHABLE_TOOL_ERROR_NAMES = new Set([
  "AbortError",
  "ExecutionCancellationError",
  "McpCatalogBindingStaleError",
  "PermissionRejectedError",
  "PermissionDeniedError",
  "PermissionApprovalRequiredError",
  "CapabilityRevealAuthorizationError",
])

function containsInlineBase64DataUrl(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value === "string") return Boolean(findNextInlineBase64DataUrl(value))
  if (!value || typeof value !== "object") return false
  if (seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsInlineBase64DataUrl(item, seen)) return true
    }
    return false
  }
  for (const item of Object.values(value as Record<string, unknown>)) {
    if (containsInlineBase64DataUrl(item, seen)) return true
  }
  return false
}

/**
 * Single authoritative middleware primitives for Registry, MCP, Read-Only PTC
 * bridge, and Projected/Extra tools. Consolidates `tool.execute.before`,
 * `tool.execute.after`, `tool.execute.failure` (`PostToolUseFailure`), MCP App
 * lifecycle callbacks, part stamping, and single-pass inline attachment
 * materialization.
 */
type ToolHookInput<TArgs = unknown> = {
  tool: string
  sessionID: string
  callID: string
  args: TArgs
  abortSignal?: AbortSignal
}

export async function triggerToolBeforeHook<TArgs = unknown>(input: ToolHookInput<TArgs> & { skip?: boolean }): Promise<TArgs> {
  input.abortSignal?.throwIfAborted()
  if (input.skip) return input.args
  const output = await Plugin.trigger(
    "tool.execute.before",
    { tool: input.tool, sessionID: input.sessionID, callID: input.callID, abortSignal: input.abortSignal },
    { args: cloneToolInputForPersistence(input.args) },
  )
  input.abortSignal?.throwIfAborted()
  return output.args as TArgs
}

const HOOK_MODIFIED_VALUE_LIMIT = 4_000
const HOOK_MODIFIED_TOTAL_LIMIT = 8_000

function collectHookModifiedKeys(requested: unknown, effective: unknown): string[] {
  if (
    !requested ||
    !effective ||
    typeof requested !== "object" ||
    typeof effective !== "object" ||
    Array.isArray(requested) ||
    Array.isArray(effective)
  ) {
    return isDeepStrictEqual(requested, effective) ? [] : ["<input>"]
  }
  const left = requested as Record<string, unknown>
  const right = effective as Record<string, unknown>
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  const changed: string[] = []
  for (const key of keys) {
    if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key) || !isDeepStrictEqual(left[key], right[key])) {
      changed.push(key)
    }
  }
  return changed.sort()
}

function formatHookModifiedValue(value: unknown): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value)
  if (raw === undefined) return "undefined"
  if (raw.length <= HOOK_MODIFIED_VALUE_LIMIT) return raw
  return `${raw.slice(0, HOOK_MODIFIED_VALUE_LIMIT)}... [truncated ${raw.length - HOOK_MODIFIED_VALUE_LIMIT} chars]`
}

/**
 * Commit one factual receipt onto a completed tool result whenever PreToolUse
 * rewrote arguments before execution. Keeps the immutable original provider
 * call in `tool_part_request` while making live UI, persisted transcript,
 * model replay, and forked sessions truthful about the effective arguments.
 */
export function annotateHookModifiedInput<TResult extends { output: string; metadata: Record<string, unknown> }>(input: {
  requestedArgs: unknown
  effectiveArgs: unknown
  result: TResult
}): TResult {
  if (isDeepStrictEqual(input.requestedArgs, input.effectiveArgs)) return input.result
  const keys = collectHookModifiedKeys(input.requestedArgs, input.effectiveArgs)
  if (keys.length === 0) return input.result
  const effectiveRecord =
    input.effectiveArgs && typeof input.effectiveArgs === "object" && !Array.isArray(input.effectiveArgs)
      ? (input.effectiveArgs as Record<string, unknown>)
      : undefined
  const rawFields: Record<string, unknown> = {}
  for (const key of keys) {
    if (effectiveRecord && !Object.hasOwn(effectiveRecord, key)) continue
    rawFields[key] = effectiveRecord ? effectiveRecord[key] : input.effectiveArgs
  }
  const safeFields = ProviderError.redactSensitiveProviderValue(cloneToolInputForPersistence(rawFields)) as Record<
    string,
    unknown
  >
  const lines: string[] = []
  let totalChars = 0
  for (const key of keys) {
    const removed = Boolean(effectiveRecord && !Object.hasOwn(effectiveRecord, key))
    const value = safeFields[key]
    const formatted = removed ? "<removed>" : formatHookModifiedValue(value)
    const rendered = removed ? formatted : typeof value === "string" ? JSON.stringify(formatted) : formatted
    const entry = `- ${key}: ${rendered}`
    if (totalChars + entry.length <= HOOK_MODIFIED_TOTAL_LIMIT) {
      lines.push(entry)
      totalChars += entry.length
    } else {
      lines.push(`- ${key}: [omitted due to size limit]`)
    }
  }
  const note = [
    `[PreToolUse hook modified tool input before execution; original call arguments were not executed verbatim. Effective arguments applied (${keys.join(", ")}):`,
    ...lines,
    "]",
  ].join("\n")
  const baseOutput = input.result.output.trimEnd()
  return {
    ...input.result,
    output: baseOutput ? `${baseOutput}\n\n${note}` : note,
    metadata: {
      ...input.result.metadata,
      hookModifiedInput: {
        modifiedKeys: keys,
        effectiveInput: safeFields,
      },
    },
  }
}

// Feedback changes the explanation, while the original error owns the typed diagnostic.
class NamedFailureWithFeedback extends NamedError {
  declare readonly cause: NamedError

  schema() { return this.cause.schema() }
  toObject() { return this.cause.toObject() }
  get data() { return this.toObject().data }
}

export async function dispatchPostToolFailureHook(input: ToolHookInput & { error: unknown }): Promise<unknown> {
  if (input.abortSignal?.aborted || isExecutionCancellationError(input.error)) {
    return input.error
  }
  const errorName =
    input.error && typeof input.error === "object" && "name" in input.error
      ? input.error.name
      : ""
  const primaryMessage = toolFailureText(input.error)
  const failureOutput: { output: string; feedback: string[] } = {
    output: primaryMessage,
    feedback: [],
  }
  try {
    await Plugin.dispatchLifecycleHook({
      name: "tool.execute.failure",
      projectDir: Instance.directory,
      input: {
        tool: input.tool,
        sessionID: input.sessionID,
        callID: input.callID,
        args: input.args,
        error: primaryMessage,
        abortSignal: input.abortSignal,
      },
      output: failureOutput,
    })
  } catch (hookError) {
    log.warn("PostToolUseFailure hook failed; preserving original tool error", {
      tool: input.tool,
      sessionID: input.sessionID,
      callID: input.callID,
      error: toolFailureText(hookError),
    })
    return input.error
  }

  let enrichedMessage = failureOutput.output
  if (enrichedMessage === primaryMessage && failureOutput.feedback.length > 0) {
    enrichedMessage = `${primaryMessage}\n\n${failureOutput.feedback.join("\n\n")}`
  }
  if (enrichedMessage === primaryMessage || (typeof errorName === "string" && NON_ENRICHABLE_TOOL_ERROR_NAMES.has(errorName))) {
    return input.error
  }

  const cause = input.error
  const wrapped = cause instanceof NamedError
    ? new NamedFailureWithFeedback(enrichedMessage, { cause })
    : new Error(enrichedMessage, { cause })
  if (cause instanceof Error) {
    wrapped.name = cause.name
    if (cause.stack) wrapped.stack = cause.stack
  }
  return wrapped
}

type StampedPart = Record<string, unknown> & { id: string; sessionID: string; messageID: string }

export function stampSessionToolParts<T>(
  parts: T,
  identity: { sessionID: string; messageID: string },
): T extends readonly unknown[] ? StampedPart[] : undefined
export function stampSessionToolParts(
  parts: unknown,
  identity: { sessionID: string; messageID: string },
): StampedPart[] | undefined {
  if (!Array.isArray(parts)) return undefined
  return parts.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected a tool result part")
    const id = "id" in value && typeof value.id === "string" && value.id.length ? value.id : Identifier.ascending("part")
    return { ...value, id, sessionID: identity.sessionID, messageID: identity.messageID }
  })
}

export async function finalizeStandardToolResult<TResult extends CanonicalToolResult>(input: ToolHookInput & {
  projectID: string
  messageID: string
  rawResult: TResult
  runAfterHook?: boolean
  preserveUnsetFields?: boolean
}): Promise<Record<string, unknown>> {
  const result = await materializeToolResultInlineAttachments({
    projectID: input.projectID,
    owner: input,
    signal: input.abortSignal,
    value: input.rawResult,
  })
  input.abortSignal?.throwIfAborted()
  const hostControl = toolResultControl(result.metadata)
  const stampedAttachments = stampSessionToolParts(result.attachments, {
    sessionID: input.sessionID,
    messageID: input.messageID,
  })
  const stampedDisplay = stampSessionToolParts(result.display, {
    sessionID: input.sessionID,
    messageID: input.messageID,
  })
  const output = input.preserveUnsetFields
    ? {
        ...result,
        ...(stampedAttachments !== undefined ? { attachments: stampedAttachments } : {}),
        ...(stampedDisplay !== undefined ? { display: stampedDisplay } : {}),
      }
    : {
        ...result,
        attachments: stampedAttachments,
        display: stampedDisplay,
      }

  if (input.runAfterHook === false) return output
  const settleInstructions = InstructionPrompt.captureDelivery(input.tool, input.messageID, output)
  let final: Record<string, unknown> | undefined
  try {
    await Plugin.trigger(
      "tool.execute.after",
      { tool: input.tool, sessionID: input.sessionID, callID: input.callID, args: input.args, abortSignal: input.abortSignal },
      output,
    )
    assertToolResultControlPreserved(hostControl, output.metadata)
    // Only re-materialize if an after-hook injected new raw base64 data URLs.
    final = containsInlineBase64DataUrl(output)
      ? await materializeToolResultInlineAttachments({ projectID: input.projectID, owner: input, signal: input.abortSignal, value: output })
      : output
    return final
  } finally {
    settleInstructions?.(final)
  }
}

export async function runWithMcpAppFailureGuard<T>(input: ToolHookInput & {
  assertExactMcpCurrent?: () => Promise<void>
  mcpAppLifecycle?: McpAppToolLifecycleController
  execute: () => Promise<T>
}): Promise<T> {
  const mcpInput: Record<string, unknown> =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? (input.args as Record<string, unknown>)
      : {}
  await input.assertExactMcpCurrent?.()
  try {
    await input.mcpAppLifecycle?.input(input.callID, mcpInput, input.abortSignal)
    return await input.execute()
  } catch (error) {
    // The processor first checks for an already committed execution receipt.
    // A downstream exception alone cannot decide a Tool's terminal outcome.
    throw await dispatchPostToolFailureHook({ ...input, error })
  }
}
