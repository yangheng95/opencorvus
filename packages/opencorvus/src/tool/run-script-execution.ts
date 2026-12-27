import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import { scriptInputJsonSchema } from "@/provider/tool-execution-input"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { CapabilityRules } from "@/capability/rules"
import { interactionScreenshots, type InteractionScreenshot } from "@/session/attachment-index"
import type { Message } from "@/session/message"
import { inspectedImagePaths, readInputPaths, returnedReadPaths } from "@/session/tool-input-norm"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProviderSchema } from "@/provider/schema"
import { NamedError } from "@opencorvus-ai/util/error"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import {
  conversationAttachmentWriteChange,
  decodeReadOutput,
  MCP_TOOL_RESULT_METADATA_FIELD,
  mcpToolResultMetadata,
} from "@opencorvus-ai/transport-protocol"
import { toolFailureText } from "./diagnostic-value"
import { dispatchPostToolFailureHook, triggerToolBeforeHook } from "./dispatcher"
import { createToolExecutionDeadline, observeToolExecutionDeadline } from "./execution-deadline"
import { surfaceToolsOf, type SurfaceBridgedTool } from "./execution-surface"
import { Tool } from "./tool"
import { getBuiltinToolManifest } from "./tool-manifest"
import { LIVE_PROGRESS_MIN_INTERVAL_MS, liveOutputPreview } from "./live-metadata-sink"
import { redactInlinePayloads } from "@/util/inline-base64"
import { safeStringify } from "@/util/log-safety"
import { sliceUtf16 } from "@/util/utf8"
import { joinAll } from "@/util/queue"
import { compiledScriptModule } from "./run-script-module"

import {
  MAX_RPC_CALLS,
  type PtcToolDescriptor,
  type RpcResponse,
  type SandboxOutcome,
  type ScriptInput,
  type WorkerMessage,
} from "./run-script-protocol"

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000
const GENERIC_JS_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "ReferenceError",
  "URIError",
  "EvalError",
])

function isStructuredHostToolError(error: unknown): error is Error {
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

function createBoundedLogBuffer() {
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
const RunScriptWorkerError = NamedError.create(
  "RunScriptWorkerError",
  z.object({
    reason: WorkerFailureReason,
    exitCode: z.number().int().nullable(),
    message: z.string(),
  }),
)

const RunScriptParams = z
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

interface ScriptRegistry {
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

function isRegistryBinding(binding: ScriptBinding): binding is ScriptRegistryBinding {
  return "tool" in binding
}

export function describeUnboundScriptTool(
  toolName: string,
  ctx: Pick<Tool.Context, "executionSurface">,
  allowMutations: boolean,
): string {
  const onSurface = ctx.executionSurface.toolIDs.includes(toolName)
  if (!onSurface || CapabilityRules.evaluate(toolName, "*", ctx.executionSurface.permission).action === "deny") {
    return `Tool '${toolName}' is denied by the current execution surface`
  }
  const manifestEntry = getBuiltinToolManifest(toolName)
  if (!allowMutations && (manifestEntry?.ptcAccess === "mutation_only" || !manifestEntry)) {
    return `Tool '${toolName}' requires allow_mutations: true inside run_script.`
  }
  return `Tool '${toolName}' is not bridged inside run_script; invoke '${toolName}' directly as a top-level tool call.`
}

// Keep declaration order on the wire even if individual definitions initialize out of order.
async function scriptBindings(tools: ScriptRegistry, ctx: Tool.Context, allowMutations: boolean) {
  const registry = new Map((await tools.all()).map((entry) => [entry.id, entry]))
  const dynamic = surfaceToolsOf(ctx.executionSurface)
  const bindings = new Map<string, ScriptBinding>()
  const descriptors = await Promise.all(
    ctx.executionSurface.toolIDs.map(async (name): Promise<PtcToolDescriptor | undefined> => {
      if (CapabilityRules.evaluate(name, "*", ctx.executionSurface.permission).action === "deny") return
      const bridged = dynamic?.get(name)
      if (bridged) {
        const writable = bridged.readonly === false
        if (writable && !allowMutations) return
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
      if (!info) return
      const access = getBuiltinToolManifest(name)?.ptcAccess
      if (access === "none" || (!allowMutations && (!access || access === "mutation_only"))) return
      const source = access ? "builtin" : "extension"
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
  return { bindings, availableTools: descriptors.filter((item) => item !== undefined) }
}

function isScriptObservation(name: string, args: unknown) {
  return (
    isWorkspaceReadOnlyBuiltin(name, args) && (name !== "todo" || (args as { action?: unknown })?.action === "read")
  )
}

type ReadSnapshot = { index: number; attachmentIndex?: number; source: unknown; imageRegion?: unknown }

interface BridgedInvocationOutcome {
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
function scriptFileChanges(tool: string, metadata: Record<string, unknown>): unknown[] {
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

async function invokeBridgedTool(
  binding: ScriptBinding,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
): Promise<BridgedInvocationOutcome> {
  const bridgedCallID = `${ctx.callID ?? "ptc"}:ptc:${rpcIndex}`
  if (!isRegistryBinding(binding)) {
    const result = await binding.invoke(rawArgs, bridgedCallID, ctx.abort)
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
    const executed = await PermissionAuthority.authorizeAndExecute(
      {
        projectID: Instance.project.id,
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        toolCallID: bridgedCallID,
        providerKind: "builtin",
        providerID: "builtin",
        toolName: builtinName,
        args: effectiveArgs,
      },
      run,
      ctx.abort,
    )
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

export const createRunScriptTool = (registry: ScriptRegistry) =>
  Tool.define("run_script", async (init) => ({
    description: [
      "Run parallel/chained host tools in an isolated QuickJS WASM sandbox (no ambient fs/shell/env/network; call `tools.available()`, `tools.schema(name)`, or `tools.describe(name)` for mounted `tools.<name>` bindings; `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa` are built in).",
      "Read-only by default. Set allow_mutations: true for mounted file editors, todo/memory writes, browser/computer actions, work artifacts, and non-readonly MCP/extension tools under the same permissions.",
      `Awaited calls return {title, output, metadata}; host attaches media and citations in invocation order. Supports at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches.`,
      "When read is mounted, use (await tools.read({filePath})).textPages[0] for plain page text. Batch textPages[i] follows input order, null for non-text. metadata.nextPages[i] is null if done, otherwise spread it into the same file's next read. A column continues the same line. Join other text pages with a newline.",
    ].join("\n"),
    parameters: RunScriptParams,
    async execute(params: z.infer<typeof RunScriptParams>, ctx) {
      const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
      using deadline = createToolExecutionDeadline({
        timeoutMs,
        settlementMs: PROCESS_SETTLEMENT_TIMEOUT_MS,
        signal: ctx.abort,
      })
      await observeToolExecutionDeadline(ctx.extra, deadline)
      let rpcCount = 0
      const timeoutText = () => `PTC run_script timed out after ${timeoutMs}ms (tool RPC calls: ${rpcCount})`
      const checkDeadline = () => {
        const signal = deadline.refresh()
        if (signal.reason === deadline.timeoutReason) throw new Error(timeoutText())
        signal.throwIfAborted()
      }
      checkDeadline()
      const allowMutations = params.allow_mutations === true
      const [{ bindings, availableTools }, wasmModule] = await joinAll([
        scriptBindings(registry, ctx, allowMutations),
        compiledScriptModule(),
      ])
      const logs = createBoundedLogBuffer()
      const stderrLogs = createBoundedLogBuffer()
      const pendingHostRpcs = new Set<Promise<void>>()
      let mutationRpcQueue: Promise<void> = Promise.resolve()
      const evidence: (Pick<BridgedInvocationOutcome, "attachments" | "sources" | "observedFiles" | "read"> & { screenshots: InteractionScreenshot[] })[] = []
      const edits: unknown[][] = []
      const restoreCallerContext = AsyncLocalStorage.snapshot()
      const scriptAbortController = new AbortController()
      const rpcAbortSignal = AbortSignal.any([deadline.signal, scriptAbortController.signal])
      // The durable reader selects the latest whole progress record. A nested
      // edit can publish a diff between log updates on this same tool part.
      let nestedProgress: Parameters<Tool.Context["metadata"]>[0] = {}
      let lastPreview = ""
      const commitProgress = () =>
        restoreCallerContext(() =>
          ctx.metadata(
            lastPreview
              ? { ...nestedProgress, metadata: { ...nestedProgress.metadata, output: lastPreview } }
              : nestedProgress,
          ),
        )
      // The observer owns the script's Tool Part. Nested calls inherit its
      // cancellation signal, while their own timers stay local to those calls.
      const { toolExecutionDeadlineObserver: _parentObserver, ...extra } = ctx.extra ?? {}
      const rpcCtx: Tool.Context = {
        ...ctx,
        extra,
        abort: rpcAbortSignal,
        metadata(value) {
          nestedProgress = value
          commitProgress()
        },
      }
      // Caller cancellation belongs to the host. Its exact reason must stay
      // on this side of the worker boundary for the batch to recognize it.
      let outcome: SandboxOutcome | { kind: "aborted"; reason: unknown } | undefined
      let workerError: Error | undefined
      let exited = false
      const rpcErrors = new Map<number, unknown>()
      let lastProgressAt = -Infinity
      let pendingProgress: ReturnType<typeof setTimeout> | undefined
      const outputPreview = () =>
        liveOutputPreview([logs.render("Stdout"), stderrLogs.render("Stderr")].filter(Boolean).join("\n\n"))
      const publishProgress = () => {
        pendingProgress = undefined
        if (outcome || exited || ctx.abort.aborted) return
        lastProgressAt = performance.now()
        const output = outputPreview()
        if (output === lastPreview) return
        lastPreview = output
        commitProgress()
      }
      // Persist the first observed log right away. Coalesce subsequent bursts
      // and publish their last change even if the script goes quiet.
      const scheduleProgress = () => {
        if (pendingProgress || outcome || exited) return
        const wait = LIVE_PROGRESS_MIN_INTERVAL_MS - (performance.now() - lastProgressAt)
        if (wait <= 0) publishProgress()
        else pendingProgress = setTimeout(publishProgress, wait)
      }
      checkDeadline()
      const worker = new Worker(workerURL("script"), {
        workerData: {
          wasmModule,
          code: params.code,
          deadlineAt: deadline.deadlineAt,
          availableTools,
        } satisfies ScriptInput,
      })
      // The first terminal event owns the outcome. Propagate cancellation to any
      // in-flight host RPCs immediately so script timeouts never stall behind slow
      // downstream tools while waiting for physical thread and RPC settlement.
      const abortScriptRpcs = (reason: string) => {
        if (!scriptAbortController.signal.aborted) {
          scriptAbortController.abort(new Error(reason))
        }
      }
      const onAbort = () => {
        if (outcome || exited || workerError) return
        const reason = deadline.signal.reason
        outcome = reason === deadline.timeoutReason ? { kind: "timeout" } : { kind: "aborted", reason }
        void worker.terminate().catch((error) => {
          workerError = error
        })
      }
      const exitCode = await new Promise<number>((resolve) => {
        worker.on("error", (error) => {
          workerError = error
          abortScriptRpcs(`PTC worker error: ${toolFailureText(error)}`)
        })
        worker.once("exit", (code) => {
          exited = true
          if (!outcome || outcome.kind !== "json") {
            abortScriptRpcs(`PTC worker exited with code ${code}`)
          }
          resolve(code)
        })
        worker.on("message", (message: WorkerMessage) => {
          if (message.kind === "stdout" || message.kind === "stderr") {
            const stream = message.kind === "stdout" ? logs : stderrLogs
            stream.push(message.text)
            if (message.text) scheduleProgress()
            return
          }
          if (message.kind === "outcome") {
            outcome ??= message.outcome
            if (message.outcome.kind === "script_error" || message.outcome.kind === "unserializable") {
              abortScriptRpcs(`PTC script failed (${message.outcome.kind})`)
            }
            return
          }
          if (outcome) return
          rpcCount += 1
          const rpcIndex = rpcCount
          const task = restoreCallerContext(async () => {
            const respond = (ok: boolean, payload: string, errorName?: string) => {
              if (!exited && !outcome)
                worker.postMessage({
                  id: message.id,
                  ok,
                  payload,
                  ...(errorName ? { errorName } : {}),
                } satisfies RpcResponse)
            }
            try {
              if (rpcIndex > MAX_RPC_CALLS) throw new Error(`PTC exceeded max tool RPC calls (${MAX_RPC_CALLS})`)
              const binding = bindings.get(message.tool)
              if (!binding) throw new Error(describeUnboundScriptTool(message.tool, ctx, allowMutations))
              const args: unknown = JSON.parse(message.argsJson)
              const serializeMutation = isRegistryBinding(binding)
                ? binding.writable && (binding.source !== "builtin" || !isScriptObservation(message.tool, args))
                : allowMutations && binding.readonly === false
              const runBridged = async () => {
                if (!isRegistryBinding(binding) || binding.source !== "builtin" || !serializeMutation)
                  return invokeBridgedTool(binding, args, rpcCtx, rpcIndex)
                const record = (metadata: Record<string, unknown>) => {
                  const files = scriptFileChanges(binding.tool.id, metadata)
                  if (files.length) edits[rpcIndex - 1] = files
                }
                // A native edit can publish committed comparisons before a later
                // diagnostic fails. Its final result owns the same invocation slot.
                const result = await invokeBridgedTool(
                  binding,
                  args,
                  {
                    ...rpcCtx,
                    metadata(value) {
                      if (value.metadata) record(value.metadata)
                      rpcCtx.metadata(value)
                    },
                  },
                  rpcIndex,
                )
                record(result.metadata)
                return result
              }
              const result = serializeMutation
                ? await (() => {
                    const next = mutationRpcQueue.then(runBridged, runBridged)
                    mutationRpcQueue = next.then(
                      () => undefined,
                      () => undefined,
                    )
                    return next
                  })()
                : await runBridged()
              if (exited || outcome) return
              const { title, output, metadata, attachments, sources } = result
              const read = isRegistryBinding(binding) && binding.source === "builtin" ? result.read : undefined
              respond(true, serializePtcRpcResponse({ title, output, metadata, textRanges: read && result.textRanges }))
              // A text-only call can carry citations. Index by invocation, not completion.
              if (attachments?.length || read || sources?.length) {
                evidence[rpcIndex - 1] = {
                  screenshots: isRegistryBinding(binding) && binding.source === "builtin"
                    ? interactionScreenshots(message.tool, attachments ?? [], metadata) : [],
                  attachments,
                  sources,
                  observedFiles: read ? result.observedFiles : undefined,
                  read,
                }
              }
            } catch (error) {
              rpcErrors.set(message.id, error)
              respond(false, toolFailureText(error), error instanceof Error ? error.name : undefined)
            }
          }).finally(() => pendingHostRpcs.delete(task))
          pendingHostRpcs.add(task)
        })
        deadline.signal.addEventListener("abort", onAbort, { once: true })
        if (deadline.signal.aborted) onAbort()
      })
      clearTimeout(pendingProgress)
      deadline.signal.removeEventListener("abort", onAbort)
      await Promise.allSettled([...pendingHostRpcs])
      const files = edits.flat()
      const aggregate = files.length > 0 && !isDeepStrictEqual(nestedProgress.metadata?.files, files)
      if (aggregate) {
        // The outer post-tool hook can fail even after the worker succeeds.
        // Keep a complete native patch receipt, including its diff, when it
        // already covers all writes. Otherwise publish the ordered aggregate.
        nestedProgress = { metadata: { files } }
      }
      // Finalize coalesced logs as data without wrapping the caller's reason.
      const finalPreview = outcome?.kind === "aborted" ? outputPreview() : lastPreview
      if (aggregate || finalPreview !== lastPreview) {
        lastPreview = finalPreview
        commitProgress()
      }
      if (outcome?.kind === "aborted") throw outcome.reason
      const stdoutSection = logs.render("Stdout")
      const stderrSection = stderrLogs.render("Stderr")
      const diagnostic = (message: string) => [message, stdoutSection, stderrSection].filter(Boolean).join("\n\n")

      if (!outcome || (outcome.kind !== "timeout" && (workerError || exitCode !== 0))) {
        throw new RunScriptWorkerError({
          reason: "worker_exit",
          exitCode,
          message: diagnostic(
            workerError?.message ?? `PTC worker exited with code ${exitCode} before delivering its result`,
          ),
        })
      }

      if (outcome.kind === "timeout") throw new Error(diagnostic(timeoutText()))
      if (outcome.kind === "unserializable") {
        throw new RunScriptWorkerError({
          reason: "worker_result",
          exitCode: 0,
          message: diagnostic(`PTC sandbox exited without a valid JSON-serializable result: ${outcome.detail}`),
        })
      }
      if (outcome.kind === "script_error") {
        if (outcome.hostRpcId !== undefined) {
          const hostError = rpcErrors.get(outcome.hostRpcId)
          if (isStructuredHostToolError(hostError)) {
            throw hostError
          }
        }
        throw new Error(diagnostic(`PTC run_script failed: ${outcome.message}`))
      }

      const sections: string[] = []
      let structuredResult: unknown
      if (stdoutSection) sections.push(stdoutSection)
      if (outcome.kind === "json") {
        const parsedValue: unknown = JSON.parse(outcome.raw, (_, value) =>
          typeof value === "string" ? redactInlinePayloads(value) : value,
        )
        if (init?.resultConsumer === "script") structuredResult = parsedValue
        const rendered = typeof parsedValue === "string" ? parsedValue : JSON.stringify(parsedValue, null, 2)
        sections.push(`Result:\n${redactInlinePayloads(rendered)}`)
      }
      if (stderrSection) sections.push(stderrSection)
      if (sections.length === 0) {
        sections.push("(script completed with no output)")
      }
      const observedFiles = evidence.flatMap((result) => result.observedFiles ?? [])
      const attachments: NonNullable<BridgedInvocationOutcome["attachments"]> = []
      const visionAttachmentIndexes: number[] = []
      const screenshots: InteractionScreenshot[] = []
      const snapshots: (ReadSnapshot & { tool: string; filePath?: string })[] = []
      const readPages: { index: number; filePath: string }[] = []
      let readOffset = 0
      // Read slots include missing entries, directories and text. Media slots
      // include attachments from other tools. Both follow invocation order.
      for (const item of evidence) {
        if (!item) continue
        if (item.read) {
          // Originals already carry their executed paths. Keep only the other
          // delivered pages here, including directories and repeated windows.
          const originals = new Set(item.read.snapshots.map((snapshot) => snapshot.index))
          for (const [index, filePath] of item.read.paths.entries()) {
            if (filePath && !originals.has(index)) readPages.push({ index: readOffset + index, filePath })
          }
          for (const { index, attachmentIndex, source, imageRegion } of item.read.snapshots) {
            snapshots.push({
              tool: item.read.tool,
              index: readOffset + index,
              filePath: item.read.paths[index],
              source,
              ...(imageRegion ? { imageRegion } : {}),
              ...(attachmentIndex !== undefined ? { attachmentIndex: attachments.length + attachmentIndex } : {}),
            })
          }
          readOffset += item.read.paths.length
        }
        for (const shot of item.screenshots) screenshots.push({ ...shot, attachmentIndex: attachments.length + shot.attachmentIndex })
        // Grids and heatmaps are new outputs, separate from the inspected inputs.
        for (const attachment of item.attachments ?? []) {
          if (item.read?.tool === "vision_inspect") visionAttachmentIndexes.push(attachments.length)
          attachments.push(attachment)
        }
      }
      const sources = evidence.flatMap((result) => result.sources ?? [])
      return {
        title: params.description ?? `PTC script (${rpcCount} tool calls)`,
        output: sections.join("\n\n"),
        ...(observedFiles.length ? { observedFiles } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(sources.length ? { sources } : {}),
        metadata: {
          rpcCalls: rpcCount,
          availableToolCount: availableTools.length,
          allowMutations,
          hasResult: true,
          ...(structuredResult !== undefined ? { structuredResult } : {}),
          ...(readPages.length ? { readPages } : {}),
          ...(snapshots.length ? { snapshots } : {}),
          ...(screenshots.length ? { interactionScreenshots: screenshots } : {}),
          ...(visionAttachmentIndexes.length ? { visionAttachmentIndexes } : {}),
          ...(files.length ? { files } : {}),
        },
      }
    },
  }))
