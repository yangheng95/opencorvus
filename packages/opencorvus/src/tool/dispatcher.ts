import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Plugin } from "@/plugin"
import { AttachmentStore } from "@/storage/attachment-store"
import { decodeDataUrlBase64Bytes } from "@/session/text-mime"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { assertToolResultControlPreserved, toolResultControl } from "@/session/tool-result-control"
import type { McpAppToolLifecycleController } from "@/interactive-artifact/mcp-app-lifecycle"
import { materializeToolResultInlineAttachments } from "@/tool/result-attachment-materialization"
import { inlineBase64DataUrlMatch } from "@/util/inline-base64"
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
  if (typeof value === "string") return Boolean(inlineBase64DataUrlMatch(value))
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
export async function triggerToolBeforeHook<TArgs = unknown>(input: {
  tool: string
  sessionID: string
  callID: string
  args: TArgs
  skip?: boolean
}): Promise<TArgs> {
  if (input.skip) return input.args
  const clonedArgs =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? { ...(input.args as Record<string, unknown>) }
      : input.args
  const output = await Plugin.trigger(
    "tool.execute.before",
    { tool: input.tool, sessionID: input.sessionID, callID: input.callID },
    { args: clonedArgs },
  )
  return output.args as TArgs
}

export async function dispatchPostToolFailureHook(input: {
  tool: string
  sessionID: string
  callID: string
  args: unknown
  error: unknown
  abortSignal?: AbortSignal
}): Promise<unknown> {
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

  if (input.error instanceof Error) {
    const wrapped = new Error(enrichedMessage, { cause: input.error })
    wrapped.name = input.error.name
    if (input.error.stack) wrapped.stack = input.error.stack
    return wrapped
  }
  return new Error(enrichedMessage, { cause: input.error })
}

export async function materializeToolResultAttachments(
  attachments: unknown,
  projectID?: string,
): Promise<unknown> {
  if (!Array.isArray(attachments) || attachments.length === 0) return attachments
  const hasInlineDataUrl = attachments.some(
    (attachment) =>
      Boolean(attachment) &&
      typeof attachment === "object" &&
      !Array.isArray(attachment) &&
      typeof (attachment as Record<string, unknown>).url === "string" &&
      typeof (attachment as Record<string, unknown>).mime === "string" &&
      ((attachment as Record<string, unknown>).url as string).startsWith("data:"),
  )
  if (!hasInlineDataUrl) return attachments
  const resolvedProjectID = projectID ?? Instance.project.id
  return Promise.all(
    attachments.map(async (attachment: unknown) => {
      if (!attachment || typeof attachment !== "object" || Array.isArray(attachment)) return attachment
      const file = attachment as Record<string, unknown>
      if (typeof file.url !== "string" || typeof file.mime !== "string") return attachment
      if (!file.url.startsWith("data:")) return attachment
      const bytes = decodeDataUrlBase64Bytes(
        file.url,
        `ToolDispatcher.materializeToolResultAttachments ${typeof file.filename === "string" ? file.filename : file.mime}`,
      )
      const ref = await AttachmentStore.write(
        resolvedProjectID,
        bytes,
        file.mime,
        typeof file.filename === "string" ? file.filename : undefined,
      )
      return {
        ...file,
        url: ref.url,
        mime: ref.mime,
      }
    }),
  )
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
>(input: {
  projectID: string
  sessionID: string
  messageID: string
  tool: string
  callID: string
  args: unknown
  rawResult: TResult
  runAfterHook?: boolean
  preserveUnsetFields?: boolean
}): Promise<Record<string, unknown>> {
  const result = await materializeToolResultInlineAttachments({
    projectID: input.projectID,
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

  if (input.runAfterHook !== false) {
    await Plugin.trigger(
      "tool.execute.after",
      { tool: input.tool, sessionID: input.sessionID, callID: input.callID, args: input.args },
      output as never,
    )
    assertToolResultControlPreserved(hostControl, output.metadata)
    // Only re-materialize if an after-hook injected new raw base64 data URLs.
    if (containsInlineBase64DataUrl(output)) {
      return materializeToolResultInlineAttachments({ projectID: input.projectID, value: output })
    }
  }
  return output
}

export async function runWithMcpAppFailureGuard<T>(input: {
  tool: string
  sessionID: string
  callID: string
  args: unknown
  abortSignal?: AbortSignal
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
    throw await dispatchPostToolFailureHook({
      tool: input.tool,
      sessionID: input.sessionID,
      callID: input.callID,
      args: input.args,
      error,
      abortSignal: input.abortSignal,
    })
  }
}
