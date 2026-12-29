import { isDeepStrictEqual } from "node:util"
import { scriptInputJsonSchema } from "@/provider/tool-execution-input"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { CapabilityRules } from "@/capability/rules"
import type { Message } from "@/session/message"
import { inspectedImagePaths, readInputPaths, returnedReadPaths } from "@/session/tool-input-norm"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProviderSchema } from "@/provider/schema"
import { NamedError } from "@opencorvus-ai/util/error"
import {
  conversationAttachmentWriteChange, decodeReadOutput, MCP_TOOL_RESULT_METADATA_FIELD, mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import { annotateHookModifiedInput, dispatchPostToolFailureHook, triggerToolBeforeHook } from "./dispatcher"
import { surfaceToolsOf, type SurfaceBridgedTool } from "./execution-surface"
import { Tool } from "./tool"
import { getBuiltinToolManifest } from "./tool-manifest"
import { redactInlinePayloads } from "@/util/inline-base64"
import { safeStringify } from "@/util/log-safety"
import { sliceUtf16 } from "@/util/utf8"
import type { PtcToolDescriptor, PtcUnavailableToolDescriptor } from "./run-script-protocol"

export const DEFAULT_TIMEOUT_MS = 30_000
export const MAX_TIMEOUT_MS = 120_000
const GENERIC_JS_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "ReferenceError",
  "URIError",
  "EvalError",
])

export function isStructuredHostToolError(error: unknown): error is Error {
  if (error instanceof NamedError) return true
  return error instanceof Error && error.name.length > 0 && !GENERIC_JS_ERROR_NAMES.has(error.name)
}
export const MAX_PTC_LOG_CHARS = 256 * 1024
export const MAX_PTC_RPC_RESPONSE_CHARS = 512 * 1024

function rpcStringChars(text: string) {
  return JSON.stringify(text).length - 2
}

// Measure disjoint accepted chunks and progressively halve the probe. This
// bounds the total work even for strings consisting entirely of JSON escapes.
function rpcPreview(text: string, budget: number, suffix: (omitted: number) => string) {
  if (text.length <= budget && rpcStringChars(text) <= budget) return text
  let remaining = budget - rpcStringChars(suffix(text.length))
  if (remaining < 0) throw new RangeError("Script RPC budget cannot fit the truncation notice")
  let end = 0
  for (let step = Math.min(text.length, remaining); step > 0 && remaining > 0; step = Math.floor(step / 2)) {
    const chunk = sliceUtf16(text, end, end + Math.min(step, remaining))
    const cost = rpcStringChars(chunk)
    if (cost > remaining) continue
    end += chunk.length
    remaining -= cost
  }
  return text.slice(0, end) + suffix(text.length - end)
}

function rpcMetadata(value: Record<string, unknown>, readCount: number | undefined, limit: number) {
  const encoded = safeStringify(value)
  if (encoded.length <= limit) return JSON.parse(encoded)
  const summary = {
    _ptcMetadataTruncated: true,
    originalMetadataChars: encoded.length,
    [MCP_TOOL_RESULT_METADATA_FIELD]: mcpToolResultMetadata(value),
  }
  // A script needs the producer's aligned cursors even when a hook added a large trace.
  const { nextPages, truncated } = value
  if (readCount !== undefined && Array.isArray(nextPages) && nextPages.length === readCount) {
    const page = safeStringify({ ...summary, nextPages, truncated })
    if (page.length <= limit) return JSON.parse(page)
  }
  return summary
}

export function serializePtcRpcResponse(
  payload: Pick<BridgedInvocationOutcome, "title" | "output" | "metadata" | "textRanges">,
  maxChars = MAX_PTC_RPC_RESPONSE_CHARS,
): string {
  if (payload.title.length + payload.output.length <= maxChars) {
    const full = safeStringify(payload)
    if (full.length <= maxChars) return full
  }
  const metadata = rpcMetadata(payload.metadata, payload.textRanges?.length, Math.floor(maxChars / 4))
  const capacity = (textRanges?: BridgedInvocationOutcome["textRanges"]) =>
    maxChars - JSON.stringify({ title: "", output: "", metadata, textRanges }).length
  const available = capacity()
  // Keep parseable output and complete read spans whenever shortening the
  // title suffices. An abbreviated nonempty title needs one ellipsis.
  const minTitle = payload.title ? 1 : 0
  const bodyChars = payload.output.length <= available ? rpcStringChars(payload.output) : Infinity
  if (bodyChars + minTitle <= available) {
    const withRanges = payload.textRanges ? capacity(payload.textRanges) : available
    const keepRanges = bodyChars + minTitle <= withRanges
    const title = rpcPreview(payload.title, (keepRanges ? withRanges : available) - bodyChars, () => "…")
    return JSON.stringify({
      title,
      output: payload.output,
      metadata,
      textRanges: keepRanges ? payload.textRanges : undefined,
    })
  }
  const notice = (omitted: number) => `\n[... ${omitted} chars truncated from PTC tool RPC response ...]`
  const noticeChars = rpcStringChars(notice(payload.output.length))
  const title = rpcPreview(payload.title, Math.min(Math.floor(available / 2), available - noticeChars), () => "…")
  const output = rpcPreview(payload.output, available - rpcStringChars(title), notice)
  return JSON.stringify({ title, output, metadata })
}

export function createBoundedLogBuffer() {
  const chunks: string[] = []
  let totalChars = 0
  return {
    push(text: string) {
      // Every console call contributes a record, including an empty one.
      const remaining = MAX_PTC_LOG_CHARS - totalChars
      const separator = chunks.length > 0 ? 1 : 0
      totalChars += text.length + separator
      if (remaining <= 0) return
      chunks.push(totalChars <= MAX_PTC_LOG_CHARS ? text : sliceUtf16(text, 0, remaining - separator))
    },
    render(header: string): string | undefined {
      if (chunks.length === 0) return undefined
      const body = chunks.join("\n")
      const droppedChars = totalChars - body.length
      const suffix =
        droppedChars > 0 ? `\n[... ${droppedChars} chars truncated from PTC ${header.toLowerCase()} output ...]` : ""
      return `${header}:\n${redactInlinePayloads(body)}${suffix}`
    },
  }
}

const WorkerFailureReason = z.enum(["worker_exit", "worker_result", "output_read"])
export const RunScriptWorkerError = NamedError.create(
  "RunScriptWorkerError",
  z.object({
    reason: WorkerFailureReason,
    exitCode: z.number().int().nullable(),
    message: z.string(),
  }),
)

export const RunScriptParams = z
  .object({
    code: z
      .string()
      .min(1)
      .describe(
        "Async JS/TS body calling tools.<name>(args) or tools.call(name, args); return a value or use console.log(...)",
      ),
    allow_mutations: z
      .boolean()
      .optional()
      .describe("Default false (read-only); true enables workspace/memory/todo mutations"),
    timeout_ms: numericInput(z.number().int().min(500).max(MAX_TIMEOUT_MS))
      .optional()
      .describe("Timeout ms (default 30000, max 120000)"),
    description: z.string().min(1).max(200).optional().describe("Short script summary"),
  })
  .strict()

export interface ScriptRegistry {
  all(): Promise<readonly Tool.Info[]>
  initialize(
    info: Tool.Info,
    options: Tool.InitContext,
  ): Promise<Awaited<ReturnType<Tool.Info["init"]>> & { id: string }>
}

type ScriptRegistryBinding = {
  source: "builtin" | "extension"
  writable: boolean
  tool: Awaited<ReturnType<ScriptRegistry["initialize"]>>
}

type ScriptBinding = ScriptRegistryBinding | SurfaceBridgedTool

export function isRegistryBinding(binding: ScriptBinding): binding is ScriptRegistryBinding {
  return "tool" in binding
}

export function describeUnboundScriptTool(
  toolName: string,
  unavailableTools: readonly PtcUnavailableToolDescriptor[],
): string {
  const withheld = unavailableTools.find(tool => tool.name === toolName)
  if (!withheld) {
    return `Tool '${toolName}' is denied by the current execution surface`
  }
  if (withheld.reason === "requires_allow_mutations") {
    return `Tool '${toolName}' requires allow_mutations: true inside run_script.`
  }
  return `Tool '${toolName}' is not bridged inside run_script; invoke '${toolName}' directly as a top-level tool call.`
}

// Keep declaration order on the wire even if individual definitions initialize out of order.
export async function scriptBindings(tools: ScriptRegistry, ctx: Tool.Context, allowMutations: boolean) {
  const registry = new Map((await tools.all()).map((entry) => [entry.id, entry]))
  const dynamic = surfaceToolsOf(ctx.executionSurface)
  const bindings = new Map<string, ScriptBinding>()
  const descriptors = await Promise.all(
    ctx.executionSurface.toolIDs.map(async (name): Promise<PtcToolDescriptor | PtcUnavailableToolDescriptor | undefined> => {
      if (CapabilityRules.evaluate(name, "*", ctx.executionSurface.permission).action === "deny") return
      const bridged = dynamic?.get(name)
      if (bridged) {
        if ("directOnly" in bridged) return { name, source: bridged.source, reason: "direct_tool_only" }
        const writable = bridged.readonly === false
        if (writable && !allowMutations) return { name, source: bridged.source, reason: "requires_allow_mutations" }
        bindings.set(name, bridged)
        return {
          name,
          source: bridged.source,
          writable,
          description: bridged.description,
          inputSchema: bridged.inputSchema,
        }
      }

      const info = registry.get(name)
      const access = getBuiltinToolManifest(name)?.ptcAccess
      const source = access ? "builtin" : "extension"
      if (!info || access === "none") return { name, source, reason: "direct_tool_only" }
      if (!allowMutations && (!access || access === "mutation_only")) {
        return { name, source, reason: "requires_allow_mutations" }
      }
      const writable = allowMutations && access !== "readonly"
      const tool = await tools.initialize(info, { agentID: ctx.agent, resultConsumer: "script" })
      bindings.set(name, { source, writable, tool })
      return {
        name,
        source,
        writable,
        description: tool.description,
        inputSchema: scriptInputJsonSchema(tool.parameters),
      }
    }),
  )
  const availableTools: PtcToolDescriptor[] = []
  const unavailableTools: PtcUnavailableToolDescriptor[] = []
  for (const descriptor of descriptors) {
    if (!descriptor) continue
    if ("reason" in descriptor) unavailableTools.push(descriptor)
    else availableTools.push(descriptor)
  }
  return { bindings, availableTools, unavailableTools }
}

export function isScriptObservation(name: string, args: unknown) {
  return (
    isWorkspaceReadOnlyBuiltin(name, args) && (name !== "todo" || (args as { action?: unknown })?.action === "read")
  )
}

export type ReadSnapshot = { index: number; attachmentIndex?: number; source: unknown; imageRegion?: unknown }

export interface BridgedInvocationOutcome {
  title: string
  output: string
  observedFiles?: string[]
  read?: { tool: string; paths: ReturnType<typeof readInputPaths>; snapshots: ReadSnapshot[] }
  textRanges?: ([number, number] | null)[]
  metadata: Record<string, unknown>
  attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
  sources?: Message.SourcePayload[]
}

/** Project committed native comparisons before the script can transform or drop its return value. */
export function scriptFileChanges(tool: string, metadata: Record<string, unknown>): unknown[] {
  if (tool === "apply_patch" && Array.isArray(metadata.files)) return metadata.files
  if (tool !== "edit" && tool !== "write") return []
  if (tool === "write" && conversationAttachmentWriteChange(metadata)) {
    const { filepath, exists, bytes, source, previousSource } = metadata
    return [{ filepath, exists, bytes, source, ...(previousSource ? { previousSource } : {}) }]
  }
  const diff = metadata.filediff
  if (!diff || typeof diff !== "object") return []
  const { file, status, before, after, additions, deletions, excerpt, comparisonKind } = diff as Record<string, unknown>
  const type = status === "added" ? "add" : status === "deleted" ? "delete" : "update"
  return [
    { filePath: file, type, ...(excerpt ? { excerpt } : { comparisonKind, before, after }), additions, deletions },
  ]
}

export async function invokeBridgedTool(
  binding: ScriptBinding,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
): Promise<BridgedInvocationOutcome> {
  const bridgedCallID = `${ctx.callID ?? "ptc"}:ptc:${rpcIndex}`
  const parentOwner = ctx.callID ? { toolCallID: ctx.callID, toolName: "run_script" } : undefined
  if (!isRegistryBinding(binding)) {
    const result = await binding.invoke(rawArgs, bridgedCallID, ctx.abort, parentOwner)
    return {
      title: result.title,
      output: result.output,
      metadata: result.metadata,
      attachments: result.attachments as Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] | undefined,
      sources: result.sources as Message.SourcePayload[] | undefined,
    }
  }

  const initialized = binding.tool
  const builtinName = initialized.id
  const assertAccess = (args: unknown) => {
    if (!binding.writable && (binding.source !== "builtin" || !isScriptObservation(builtinName, args))) {
      throw new Error(`Tool '${builtinName}' only permits read-only observation actions inside run_script`)
    }
  }
  // A script may use the same strict root union it sees in the model's tool definitions.
  const model = ctx.extra?.model
  const args = model ? ProviderSchema.materializeInput(model, initialized.parameters, rawArgs) : rawArgs
  const parsedArgs = initialized.parameters.parse(args)
  assertAccess(parsedArgs)
  const updated = await triggerToolBeforeHook({
    tool: builtinName,
    sessionID: ctx.sessionID,
    callID: bridgedCallID,
    args: parsedArgs,
    abortSignal: ctx.abort,
  })
  const effectiveArgs = isDeepStrictEqual(parsedArgs, updated) ? parsedArgs : initialized.parameters.parse(updated)
  if (effectiveArgs !== parsedArgs) assertAccess(effectiveArgs)
  const bridgedCtx: Tool.Context = {
    ...ctx,
    callID: bridgedCallID,
  }
  const readPaths = binding.source === "builtin" && builtinName === "read" ? readInputPaths(effectiveArgs) : undefined
  const run = async () => initialized.execute(effectiveArgs as never, bridgedCtx)
  try {
    const executed = annotateHookModifiedInput({
      requestedArgs: parsedArgs,
      effectiveArgs,
      result: await PermissionAuthority.authorizeAndExecute(
        {
          projectID: Instance.project.id,
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          toolCallID: bridgedCallID,
          ...(parentOwner ? { parentToolCallID: parentOwner.toolCallID, parentToolName: parentOwner.toolName } : {}),
          providerKind: "builtin",
          providerID: "builtin",
          toolName: builtinName,
          args: effectiveArgs,
        },
        run,
        ctx.abort,
      ),
    })
    const receipt = readPaths && executed.output
    await Plugin.trigger(
      "tool.execute.after",
      {
        tool: builtinName,
        sessionID: ctx.sessionID,
        callID: bridgedCallID,
        args: effectiveArgs,
        abortSignal: ctx.abort,
      },
      executed,
    )
    const paths =
      binding.source === "builtin" && builtinName === "vision_inspect"
        ? inspectedImagePaths(executed.metadata)
        : readPaths && returnedReadPaths(readPaths, executed.metadata.missingIndexes)
    if (!paths) return executed
    const { source, imageRegion, snapshots } = executed.metadata
    const records: ReadSnapshot[] = Array.isArray(snapshots) ? snapshots : []
    if (!Array.isArray(snapshots) && source)
      records.push({
        index: 0,
        source,
        imageRegion,
        ...(executed.attachments?.length ? { attachmentIndex: 0 } : {}),
      })
    // Appended feedback leaves the entire read receipt at offset zero.
    // A replacement must supply its own visible, decodable page.
    const sections =
      receipt === undefined
        ? undefined
        : decodeReadOutput(executed.output.startsWith(receipt) ? receipt : executed.output, executed.metadata)?.sections
    const textRanges = readPaths?.map((_, index) => sections?.[index]?.textRange ?? null)
    return { ...executed, textRanges, read: { tool: builtinName, paths, snapshots: records } }
  } catch (error) {
    throw await dispatchPostToolFailureHook({
      tool: builtinName,
      sessionID: ctx.sessionID,
      callID: bridgedCallID,
      args: effectiveArgs,
      error,
      abortSignal: ctx.abort,
    })
  }
}
