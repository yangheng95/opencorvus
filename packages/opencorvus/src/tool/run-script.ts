import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { Worker } from "node:worker_threads"
import { asSchema } from "ai"
import z from "zod"
import { CapabilityRules } from "@/capability/rules"
import type { Message } from "@/session/message"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProviderSchema } from "@/provider/schema"
import { NamedError } from "@opencorvus-ai/util/error"
import { conversationAttachmentWriteChange } from "@opencorvus-ai/transport-protocol"
import { dispatchPostToolFailureHook } from "./dispatcher"
import { readOnlySurfaceToolsOf, type ReadOnlySurfaceBridgedTool } from "./execution-surface"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { getBuiltinToolManifest } from "./tool-manifest"
import { LIVE_PROGRESS_MIN_INTERVAL_MS, liveOutputPreview } from "./live-metadata-sink"
import { redactInlinePayloads } from "@/util/inline-base64"
import { safeStringify } from "@/util/log-safety"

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
export const MAX_PTC_LOG_CHARS = 256 * 1024
export const MAX_PTC_RPC_RESPONSE_CHARS = 512 * 1024

export function serializePtcRpcResponse(
  payload: { title: string; output: string; metadata: Record<string, unknown> },
  maxChars = MAX_PTC_RPC_RESPONSE_CHARS,
): string {
  const full = safeStringify(payload)
  if (full.length <= maxChars) return full
  const metadataJson = safeStringify(payload.metadata)
  const boundedMetadata =
    metadataJson.length <= Math.floor(maxChars / 4)
      ? payload.metadata
      : { _ptcMetadataTruncated: true, originalMetadataChars: metadataJson.length }
  const overhead = safeStringify({ title: payload.title, output: "", metadata: boundedMetadata }).length + 128
  const outputBudget = Math.max(256, maxChars - overhead)
  const truncatedOutput =
    payload.output.length > outputBudget
      ? `${payload.output.slice(0, outputBudget)}\n[... ${payload.output.length - outputBudget} chars truncated from PTC tool RPC response ...]`
      : payload.output
  return safeStringify({
    title: payload.title,
    output: truncatedOutput,
    metadata: boundedMetadata,
  })
}

function createBoundedLogBuffer(maxChars = MAX_PTC_LOG_CHARS) {
  const chunks: string[] = []
  let retainedChars = 0
  let droppedChars = 0
  return {
    push(text: string) {
      if (!text) return
      const separator = chunks.length > 0 ? 1 : 0
      const remaining = maxChars - retainedChars - separator
      if (remaining <= 0) {
        droppedChars += text.length + separator
        return
      }
      if (text.length <= remaining) {
        chunks.push(text)
        retainedChars += text.length + separator
        return
      }
      chunks.push(text.slice(0, remaining))
      retainedChars += remaining + separator
      droppedChars += text.length - remaining
    },
    render(header: string): string | undefined {
      if (chunks.length === 0 && droppedChars === 0) return undefined
      const body = chunks.join("\n")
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

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe("Async JS/TS body calling tools.<name>(args) or tools.call(name, args); return a value or use console.log(...)"),
  allow_mutations: z
    .boolean()
    .optional()
    .describe("Default false (read-only); true enables workspace/memory/todo mutations"),
  timeout_ms: z.coerce
    .number()
    .int()
    .min(500)
    .max(MAX_TIMEOUT_MS)
    .optional()
    .describe("Timeout ms (default 30000, max 120000)"),
  description: z.string().min(1).max(200).optional().describe("Short script summary"),
})

type ScriptRegistryBinding = {
  source: "builtin" | "extension"
  info: Tool.Info
  writable: boolean
  initialized?: ReturnType<Tool.Info["init"]>
}

type ScriptBinding = ScriptRegistryBinding | ReadOnlySurfaceBridgedTool

function isRegistryBinding(binding: ScriptBinding): binding is ScriptRegistryBinding {
  return "info" in binding
}

function extractToolInputJsonSchema(parameters: unknown): Record<string, unknown> | undefined {
  if (!parameters) return undefined
  try {
    const raw = asSchema(parameters as never).jsonSchema
    if (raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { then?: unknown }).then !== "function") {
      return raw as Record<string, unknown>
    }
  } catch {
    // Graceful fallback if custom schema lacks synchronous JSON Schema export.
  }
  return undefined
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
  if (manifestEntry?.ptcAccess === "none") {
    return `Tool '${toolName}' is not bridged inside run_script; invoke '${toolName}' directly as a top-level tool call.`
  }
  if (!allowMutations && (manifestEntry?.ptcAccess === "mutation_only" || !manifestEntry)) {
    return `Tool '${toolName}' requires allow_mutations: true inside run_script.`
  }
  return `Tool '${toolName}' is not bridged inside run_script; invoke '${toolName}' directly as a top-level tool call.`
}

// Resolve the current registration once. The worker receives descriptors with
// schemas/descriptions for runtime introspection (`tools.schema` / `tools.describe`).
async function scriptBindings(ctx: Tool.Context, allowMutations: boolean) {
  const registry = new Map((await ToolRegistry.all()).map((entry) => [entry.id, entry]))
  const dynamic = readOnlySurfaceToolsOf(ctx.executionSurface)
  const bindings = new Map<string, ScriptBinding>()
  for (const name of ctx.executionSurface.toolIDs) {
    if (CapabilityRules.evaluate(name, "*", ctx.executionSurface.permission).action === "deny") continue
    const bridged = dynamic.get(name)
    if (bridged) {
      const isReadOnlyBridged = bridged.readonly !== false
      if (!isReadOnlyBridged && !allowMutations) continue
      bindings.set(name, bridged)
      continue
    }
    const info = registry.get(name)
    if (!info) continue
    const manifestEntry = getBuiltinToolManifest(name)
    if (manifestEntry) {
      const access = manifestEntry.ptcAccess
      if (access === "none" || (access === "mutation_only" && !allowMutations)) continue
      bindings.set(name, { source: "builtin", info, writable: allowMutations && access !== "readonly" })
      continue
    }
    // Dynamic ExtensionHost plugin tools registered in ToolRegistry are exposed under allow_mutations: true.
    if (!allowMutations) continue
    bindings.set(name, { source: "extension", info, writable: true })
  }
  return bindings
}

async function buildAvailableToolDescriptors(
  bindings: Map<string, ScriptBinding>,
  ctx: Tool.Context,
  allowMutations: boolean,
): Promise<PtcToolDescriptor[]> {
  const entries = [...bindings.entries()]
  return Promise.all(
    entries.map(async ([name, binding]): Promise<PtcToolDescriptor> => {
      if (isRegistryBinding(binding)) {
        const initialized = await (binding.initialized ??= binding.info.init({
          agentID: ctx.agent,
          resultConsumer: "script",
        }))
        const inputSchema = extractToolInputJsonSchema(initialized.parameters)
        return {
          name,
          source: binding.source,
          writable: binding.writable,
          description: initialized.description,
          ...(inputSchema ? { inputSchema } : {}),
        }
      }
      return {
        name,
        source: binding.source,
        writable: allowMutations && binding.readonly === false,
        ...(binding.description ? { description: binding.description } : {}),
        ...(binding.inputSchema ? { inputSchema: binding.inputSchema } : {}),
      }
    }),
  )
}

function isScriptObservation(name: string, args: unknown) {
  return isWorkspaceReadOnlyBuiltin(name, args) &&
    (name !== "todo" || (args as { action?: unknown })?.action === "read")
}

interface BridgedInvocationOutcome {
  title: string
  output: string
  observedFiles?: string[]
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
  return [{ filePath: file, type, ...(excerpt ? { excerpt } : { comparisonKind, before, after }), additions, deletions }]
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

  const builtinName = binding.info.id
  const assertAccess = (args: unknown) => {
    if (!binding.writable && (binding.source !== "builtin" || !isScriptObservation(builtinName, args))) {
      throw new Error(`Tool '${builtinName}' only permits read-only observation actions inside run_script`)
    }
  }
  const initialized = await (binding.initialized ??= binding.info.init({ agentID: ctx.agent, resultConsumer: "script" }))
  // A script may use the same strict root union it sees in the model's tool definitions.
  const model = ctx.extra?.model
  const args = model ? ProviderSchema.materializeInput(model, initialized.parameters, rawArgs) : rawArgs
  const parsedArgs = initialized.parameters.parse(args)
  assertAccess(parsedArgs)
  const beforeHookOutput = await Plugin.trigger(
    "tool.execute.before",
    { tool: builtinName, sessionID: ctx.sessionID, callID: bridgedCallID },
    {
      args:
        parsedArgs && typeof parsedArgs === "object" && !Array.isArray(parsedArgs)
          ? { ...(parsedArgs as Record<string, unknown>) }
          : parsedArgs,
    },
  )
  const effectiveArgs = isDeepStrictEqual(parsedArgs, beforeHookOutput.args)
    ? parsedArgs
    : initialized.parameters.parse(beforeHookOutput.args)
  if (effectiveArgs !== parsedArgs) assertAccess(effectiveArgs)
  const bridgedCtx: Tool.Context = {
    ...ctx,
    callID: bridgedCallID,
  }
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
    await Plugin.trigger(
      "tool.execute.after",
      { tool: builtinName, sessionID: ctx.sessionID, callID: bridgedCallID, args: effectiveArgs },
      executed,
    )
    return executed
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

export const RunScriptTool = Tool.define("run_script", {
  description: [
    "Run parallel/chained host tools in an isolated QuickJS WASM sandbox (no ambient fs/shell/env/network; call `tools.available()`, `tools.schema(name)`, or `tools.describe(name)` for mounted `tools.<name>` bindings; `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa` are built in).",
    "Read-only by default. Set allow_mutations: true for mounted file editors, todo/memory writes, browser/computer actions, work artifacts, and non-readonly MCP/extension tools under the same permissions.",
    `Awaited calls return {title, output, metadata}; host attaches snapshot media/sources in order. Supports at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches.`,
  ].join("\n"),
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const allowMutations = params.allow_mutations === true
    const bindings = await scriptBindings(ctx, allowMutations)
    const availableTools = await buildAvailableToolDescriptors(bindings, ctx, allowMutations)
    const logs = createBoundedLogBuffer()
    const stderrLogs = createBoundedLogBuffer()
    const pendingHostRpcs = new Set<Promise<void>>()
    let mutationRpcQueue: Promise<void> = Promise.resolve()
    const evidence: Pick<BridgedInvocationOutcome, "attachments" | "sources" | "observedFiles">[] = []
    const edits: unknown[][] = []
    const restoreCallerContext = AsyncLocalStorage.snapshot()
    const scriptAbortController = new AbortController()
    const rpcAbortSignal = AbortSignal.any([ctx.abort, scriptAbortController.signal])
    // The durable reader selects the latest whole progress record. A nested
    // edit can publish a diff between log updates on this same tool part.
    let nestedProgress: Parameters<Tool.Context["metadata"]>[0] = {}
    let lastPreview = ""
    const commitProgress = () => restoreCallerContext(() => ctx.metadata(
      lastPreview ? { ...nestedProgress, metadata: { ...nestedProgress.metadata, output: lastPreview } } : nestedProgress,
    ))
    const rpcCtx: Tool.Context = {
      ...ctx,
      abort: rpcAbortSignal,
      metadata(value) {
        nestedProgress = value
        commitProgress()
      },
    }
    let rpcCount = 0
    let outcome: SandboxOutcome | undefined
    let workerError: Error | undefined
    let exited = false
    let lastProgressAt = -Infinity
    let pendingProgress: ReturnType<typeof setTimeout> | undefined
    const publishProgress = () => {
      pendingProgress = undefined
      if (outcome || exited || ctx.abort.aborted) return
      lastProgressAt = performance.now()
      const output = liveOutputPreview([logs.render("Stdout"), stderrLogs.render("Stderr")].filter(Boolean).join("\n\n"))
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
    const worker = new Worker(new URL("./run-script-worker.ts", import.meta.url), {
      workerData: {
        code: params.code,
        deadlineAt: Date.now() + timeoutMs,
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
    const terminate = (terminal: SandboxOutcome) => {
      if (outcome || exited) return
      outcome = terminal
      abortScriptRpcs(
        terminal.kind === "timeout"
          ? `PTC run_script timed out after ${timeoutMs}ms`
          : `PTC run_script terminated (${terminal.kind})`,
      )
      void worker.terminate().catch((error) => {
        workerError = error
      })
    }
    const onAbort = () => terminate({ kind: "aborted" })
    const masterTimer = setTimeout(() => terminate({ kind: "timeout" }), timeoutMs)
    const exitCode = await new Promise<number>((resolve) => {
      worker.on("error", (error) => {
        workerError = error
        abortScriptRpcs(`PTC worker error: ${error instanceof Error ? error.message : String(error)}`)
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
          const respond = (ok: boolean, payload: string) => {
            if (!exited && !outcome) worker.postMessage({ id: message.id, ok, payload } satisfies RpcResponse)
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
                const files = scriptFileChanges(binding.info.id, metadata)
                if (files.length) edits[rpcIndex - 1] = files
              }
              // A native edit can publish committed comparisons before a later
              // diagnostic fails. Its final result owns the same invocation slot.
              const result = await invokeBridgedTool(binding, args, {
                ...rpcCtx,
                metadata(value) {
                  if (value.metadata) record(value.metadata)
                  rpcCtx.metadata(value)
                },
              }, rpcIndex)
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
            respond(true, serializePtcRpcResponse({ title, output, metadata }))
            // An Office or explicit file snapshot has provenance even when it
            // supplies no model media. Keep the whole producing call in order.
            const snapshot = message.tool === "read" &&
              (metadata.readType === "binary" || (Array.isArray(metadata.snapshots) && metadata.snapshots.length > 0))
            const observedFiles = isRegistryBinding(binding) && binding.source === "builtin" && message.tool === "read" ? result.observedFiles : undefined
            if (attachments?.length || snapshot || observedFiles?.length) {
              evidence[rpcIndex - 1] = { attachments, sources: attachments?.length || snapshot ? sources : undefined, observedFiles }
            }
          } catch (error) {
            respond(false, error instanceof Error ? error.message : String(error))
          }
        }).finally(() => pendingHostRpcs.delete(task))
        pendingHostRpcs.add(task)
      })
      ctx.abort.addEventListener("abort", onAbort, { once: true })
      if (ctx.abort.aborted) onAbort()
    })
    clearTimeout(masterTimer)
    clearTimeout(pendingProgress)
    ctx.abort.removeEventListener("abort", onAbort)
    await Promise.allSettled([...pendingHostRpcs])
    const files = edits.flat()
    if (files.length && (workerError || exitCode !== 0 || (outcome?.kind !== "json" && outcome?.kind !== "empty"))) {
      // Failed tools keep the last committed progress. Publish one aggregate
      // after pending calls settle, without copying every prior edit per call.
      nestedProgress = { metadata: { files } }
      commitProgress()
    }
    const stdoutSection = logs.render("Stdout")
    const stderrSection = stderrLogs.render("Stderr")
    const diagnostic = (message: string) => [message, stdoutSection, stderrSection].filter(Boolean).join("\n\n")

    if (!outcome || (outcome.kind !== "aborted" && outcome.kind !== "timeout" && (workerError || exitCode !== 0))) {
      throw new RunScriptWorkerError({
        reason: "worker_exit",
        exitCode,
        message: diagnostic(
          workerError?.message ?? `PTC worker exited with code ${exitCode} before delivering its result`,
        ),
      })
    }

    if (outcome.kind === "aborted") {
      throw new Error(diagnostic("PTC script aborted"))
    }
    if (outcome.kind === "timeout") {
      throw new Error(diagnostic(`PTC run_script timed out after ${timeoutMs}ms (tool RPC calls: ${rpcCount})`))
    }
    if (outcome.kind === "unserializable") {
      throw new RunScriptWorkerError({
        reason: "worker_result",
        exitCode: 0,
        message: diagnostic(`PTC sandbox exited without a valid JSON-serializable result: ${outcome.detail}`),
      })
    }
    if (outcome.kind === "script_error") {
      throw new Error(diagnostic(`PTC run_script failed: ${outcome.message}`))
    }

    const sections: string[] = []
    if (stdoutSection) sections.push(stdoutSection)
    if (outcome.kind === "json") {
      const parsedValue: unknown = JSON.parse(outcome.raw)
      if (parsedValue !== null) {
        const rendered = typeof parsedValue === "string" ? parsedValue : JSON.stringify(parsedValue, null, 2)
        sections.push(`Result:\n${redactInlinePayloads(rendered)}`)
      }
    }
    if (stderrSection) sections.push(stderrSection)
    if (sections.length === 0) {
      sections.push("(script completed with no output)")
    }
    const observedFiles = evidence.flatMap((result) => result.observedFiles ?? [])
    const attachments = evidence.flatMap((result) => result.attachments ?? [])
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
        ...(files.length ? { files } : {}),
      },
    }
  },
})
