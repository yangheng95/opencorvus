import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Plugin } from "@/plugin"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { InstructionPrompt } from "@/session/instruction"
import { assertToolResultControlPreserved, toolResultControl } from "@/session/tool-result-control"
import type { McpAppToolLifecycleController } from "@/interactive-artifact/mcp-app-lifecycle"
import { cloneToolInputForPersistence, materializeToolResultInlineAttachments } from "@/tool/result-attachment-materialization"
import { findNextInlineBase64DataUrl } from "@/util/inline-base64"
import { Log } from "@/util/log"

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
      ? String((input.error as { name?: unknown }).name)
      : ""
  const primaryMessage = input.error instanceof Error ? input.error.message : String(input.error)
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
      error: hookError instanceof Error ? hookError.message : String(hookError),
    })
    return input.error
  }

  let enrichedMessage = failureOutput.output
  if (enrichedMessage === primaryMessage && failureOutput.feedback.length > 0) {
    enrichedMessage = `${primaryMessage}\n\n${failureOutput.feedback.join("\n\n")}`
  }
  if (enrichedMessage === primaryMessage || NON_ENRICHABLE_TOOL_ERROR_NAMES.has(errorName)) {
    return input.error
  }

  const cause = input.error
  const wrapped = cause instanceof NamedError
    ? new NamedFailureWithFeedback(enrichedMessage, { cause })
    : new Error(enrichedMessage, { cause })
  if (cause instanceof Error) {
    wrapped.name = errorName
    if (cause.stack) wrapped.stack = cause.stack
  }
  return wrapped
}

export function stampSessionToolParts<T>(
  parts: T,
  identity: { sessionID: string; messageID: string },
): T extends readonly unknown[] ? Array<Record<string, unknown>> : undefined {
  if (!Array.isArray(parts)) return undefined as never
  return parts.map((part: any) => ({
    ...part,
    id: typeof part?.id === "string" && part.id.length > 0 ? part.id : Identifier.ascending("part"),
    sessionID: identity.sessionID,
    messageID: identity.messageID,
  })) as never
}

export async function finalizeStandardToolResult<
  TResult extends { metadata?: unknown; attachments?: unknown; display?: unknown },
>(input: ToolHookInput & {
  projectID: string
  messageID: string
  rawResult: TResult
  runAfterHook?: boolean
  preserveUnsetFields?: boolean
}): Promise<Record<string, unknown>> {
  const result = await materializeToolResultInlineAttachments({
    projectID: input.projectID,
    owner: input,
    value: input.rawResult,
  })
  const hostControl = toolResultControl(result.metadata)
  const stampedAttachments = stampSessionToolParts(result.attachments, {
    sessionID: input.sessionID,
    messageID: input.messageID,
  })
  const stampedDisplay = stampSessionToolParts(result.display, {
    sessionID: input.sessionID,
    messageID: input.messageID,
  })
  const output: Record<string, unknown> = input.preserveUnsetFields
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
      output as never,
    )
    assertToolResultControlPreserved(hostControl, output.metadata)
    // Only re-materialize if an after-hook injected new raw base64 data URLs.
    final = containsInlineBase64DataUrl(output)
      ? await materializeToolResultInlineAttachments({ projectID: input.projectID, owner: input, value: output })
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
  if (input.assertExactMcpCurrent) {
    try {
      await input.assertExactMcpCurrent()
    } catch (error) {
      if (input.mcpAppLifecycle?.started(input.callID)) {
        await input.mcpAppLifecycle.fail(input.callID, mcpInput, error)
      }
      throw error
    }
  }
  try {
    await input.mcpAppLifecycle?.input(input.callID, mcpInput)
    return await input.execute()
  } catch (error) {
    if (input.mcpAppLifecycle) {
      if (input.abortSignal?.aborted) {
        await input.mcpAppLifecycle.cancel(input.callID, mcpInput, "Tool execution cancelled")
      } else {
        await input.mcpAppLifecycle.fail(input.callID, mcpInput, error)
      }
    }
    throw await dispatchPostToolFailureHook({ ...input, error })
  }
}
