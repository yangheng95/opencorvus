import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { Worker } from "node:worker_threads"
import z from "zod"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { CapabilityRules } from "@/capability/rules"
import type { Message } from "@/session/message"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { ProviderSchema } from "@/provider/schema"
import { NamedError } from "@opencorvus-ai/util/error"
import { ApplyPatchTool } from "./apply_patch"
import { ArtifactReadTool, ArtifactSearchTool } from "./artifact-catalog"
import { CodeIntelTool } from "./code-intel"
import { ExternalCodeSearchTool } from "./codesearch"
import { ContinuousGoalTools } from "./continuous-goal"
import { DelegateAgentTool } from "./delegate-agent"
import { dispatchPostToolFailureHook } from "./dispatcher"
import { EditTool } from "./edit"
import { readOnlySurfaceToolsOf } from "./execution-surface"
import { GlobTool } from "./glob"
import { SearchCodeTool } from "./grep"
import { ListTool } from "./ls"
import { MemoryTool } from "./memory"
import { ProcessTool } from "./process"
import { ReadTool } from "./read"
import { TodoTool } from "./todo"
import { Tool } from "./tool"
import { WebFetchTool } from "./webfetch"
import { WebSearchTool } from "./websearch"
import { WorkArtifactInspectTool } from "./work-artifact"
import { WriteTool } from "./write"
import { BrowserObserveTool } from "@/browser-use/tools"
import { ComputerDiscoverTool, ComputerObserveTool } from "@/computer-use/tools"
import { redactInlinePayloads } from "@/util/inline-base64"
import { safeStringify } from "@/util/log-safety"

import {
  MAX_RPC_CALLS,
  PTC_MUTATION_ONLY_TOOL_NAMES,
  PTC_TOOL_NAMES,
  type PtcToolDescriptor,
  type PtcToolName,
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

const GetContinuousGoalTool = ContinuousGoalTools.find((item) => item.id === "get_continuous_goal")!

const PTC_ALLOWED_TOOLS = {
  read: ReadTool,
  glob: GlobTool,
  search_code: SearchCodeTool,
  list: ListTool,
  code_intel: CodeIntelTool,
  todo: TodoTool,
  memory: MemoryTool,
  webfetch: WebFetchTool,
  websearch: WebSearchTool,
  external_code_search: ExternalCodeSearchTool,
  process: ProcessTool,
  delegate_agent: DelegateAgentTool,
  artifact_search: ArtifactSearchTool,
  artifact_read: ArtifactReadTool,
  work_artifact_inspect: WorkArtifactInspectTool,
  get_continuous_goal: GetContinuousGoalTool,
  browser_observe: BrowserObserveTool,
  computer_discover: ComputerDiscoverTool,
  computer_observe: ComputerObserveTool,
  apply_patch: ApplyPatchTool,
  edit: EditTool,
  write: WriteTool,
} as const satisfies Record<PtcToolName, Tool.Info>

const PTC_MUTATION_ONLY_SET = new Set<string>(PTC_MUTATION_ONLY_TOOL_NAMES)

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe("Async JS/TS body calling tools.<name>(args) or tools.call(name, args); return JSON or log"),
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

function isToolPermittedOnExecutionSurface(toolName: string, ctx: Tool.Context): boolean {
  if (CapabilityRules.evaluate(toolName, "*", ctx.executionSurface.permission).action === "deny") {
    return false
  }
  if (ctx.executionSurface.toolIDs.includes(toolName)) {
    return true
  }
  if (ctx.executionSurface.harness_projection) {
    return harnessGrantedRefs(ctx.executionSurface.harness_projection, "execute").some(
      (ref) => (ref.kind === "tool" || ref.kind === "mcp_tool") && ref.local_ref === toolName,
    )
  }
  return false
}

export function resolveAvailablePtcTools(
  ctx: Tool.Context,
  options?: { allowMutations?: boolean },
): PtcToolDescriptor[] {
  const allowMutations = options?.allowMutations === true
  const descriptors: PtcToolDescriptor[] = []
  const seen = new Set<string>()
  for (const name of PTC_TOOL_NAMES) {
    if (!allowMutations && PTC_MUTATION_ONLY_SET.has(name)) continue
    if (!isToolPermittedOnExecutionSurface(name, ctx)) continue
    seen.add(name)
    descriptors.push({ name, source: "builtin" })
  }
  for (const [name, bridged] of readOnlySurfaceToolsOf(ctx.executionSurface)) {
    if (seen.has(name)) continue
    if (CapabilityRules.evaluate(name, "*", ctx.executionSurface.permission).action === "deny") continue
    if (!ctx.executionSurface.toolIDs.includes(name) && bridged.source !== "extension") continue
    seen.add(name)
    descriptors.push({ name, source: bridged.source })
  }
  return descriptors
}

interface BridgedInvocationOutcome {
  title: string
  output: string
  metadata: Record<string, unknown>
  attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
  sources?: Message.SourcePayload[]
}

type InitializedPtcTool = Awaited<ReturnType<Tool.Info["init"]>>

async function invokeBridgedTool(
  toolName: string,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
  options?: { allowMutations?: boolean; initializedTools?: Map<PtcToolName, Promise<InitializedPtcTool>> },
): Promise<BridgedInvocationOutcome> {
  const allowMutations = options?.allowMutations === true
  if (CapabilityRules.evaluate(toolName, "*", ctx.executionSurface.permission).action === "deny") {
    throw new Error(`Tool '${toolName}' is denied by the current execution surface`)
  }
  const bridgedCallID = `${ctx.callID ?? "ptc"}:ptc:${rpcIndex}`

  const dynamicReadOnly = readOnlySurfaceToolsOf(ctx.executionSurface).get(toolName)
  if (dynamicReadOnly) {
    if (!ctx.executionSurface.toolIDs.includes(toolName) && dynamicReadOnly.source !== "extension") {
      throw new Error(`Tool '${toolName}' is not active on the current execution surface`)
    }
    const result = await dynamicReadOnly.invoke(rawArgs, bridgedCallID, ctx.abort)
    return {
      title: result.title,
      output: result.output,
      metadata: result.metadata,
      attachments: result.attachments as Omit<Message.FilePart, "id" | "sessionID" | "messageID">[] | undefined,
      sources: result.sources as Message.SourcePayload[] | undefined,
    }
  }

  if (!Object.hasOwn(PTC_ALLOWED_TOOLS, toolName)) {
    throw new Error(`Tool '${toolName}' is not permitted inside run_script`)
  }
  const builtinName = toolName as PtcToolName
  const isReadOnlyPtcAction = (candidateArgs: unknown) =>
    isWorkspaceReadOnlyBuiltin(builtinName, candidateArgs) &&
    (builtinName !== "todo" || (candidateArgs as { action?: unknown })?.action === "read")
  const assertReadOnlyPtcAction = (candidateArgs: unknown) => {
    if (!isReadOnlyPtcAction(candidateArgs)) {
      throw new Error(
        `Tool '${builtinName}' only permits read-only observation actions inside run_script unless allow_mutations: true is passed`,
      )
    }
  }
  if (!isToolPermittedOnExecutionSurface(toolName, ctx)) {
    throw new Error(`Tool '${toolName}' is not available on the current execution surface`)
  }
  const toolInfo = PTC_ALLOWED_TOOLS[builtinName]
  const cache = options?.initializedTools
  let initPromise = cache?.get(builtinName)
  if (!initPromise) {
    initPromise = toolInfo.init({ agentID: ctx.agent, resultConsumer: "script" })
    if (cache) {
      cache.set(builtinName, initPromise)
      void initPromise.catch(() => {
        if (cache.get(builtinName) === initPromise) cache.delete(builtinName)
      })
    }
  }
  const initialized = await initPromise
  // A script may use the same strict root union it sees in the model's tool definitions.
  const model = ctx.extra?.model
  const args = model ? ProviderSchema.materializeInput(model, initialized.parameters, rawArgs) : rawArgs
  if (!allowMutations) assertReadOnlyPtcAction(args)
  const parsedArgs = initialized.parameters.parse(args)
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
  if (!allowMutations) {
    assertReadOnlyPtcAction(effectiveArgs)
  }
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
    "Run parallel/chained host tools in an isolated QuickJS WASM sandbox (no ambient fs/shell/env/network; call `tools.available()` for mounted `tools.<name>` bindings).",
    "Read-only by default (`allow_mutations: true` enables `apply_patch`, `edit`, `write`, `todo`, `memory` under PermissionAuthority/Sandbox).",
    `Awaited calls return {title, output, metadata}; host attaches snapshot media/sources in order. Supports at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches.`,
  ].join("\n"),
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const allowMutations = params.allow_mutations === true
    const availableTools = resolveAvailablePtcTools(ctx, { allowMutations })
    const initializedTools = new Map<PtcToolName, Promise<InitializedPtcTool>>()
    const logs = createBoundedLogBuffer()
    const stderrLogs = createBoundedLogBuffer()
    const pendingHostRpcs = new Set<Promise<void>>()
    let mutationRpcQueue: Promise<void> = Promise.resolve()
    const evidence: Pick<BridgedInvocationOutcome, "attachments" | "sources">[] = []
    const restoreCallerContext = AsyncLocalStorage.snapshot()
    const scriptAbortController = new AbortController()
    const rpcAbortSignal = AbortSignal.any([ctx.abort, scriptAbortController.signal])
    const rpcCtx: Tool.Context = {
      ...ctx,
      abort: rpcAbortSignal,
    }
    let rpcCount = 0
    let outcome: SandboxOutcome | undefined
    let workerError: Error | undefined
    let exited = false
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
        if (message.kind === "stdout") {
          logs.push(message.text)
          return
        }
        if (message.kind === "stderr") {
          stderrLogs.push(message.text)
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
            const args: unknown = JSON.parse(message.argsJson)
            const serializeMutation =
              allowMutations &&
              (!isWorkspaceReadOnlyBuiltin(message.tool, args) ||
                (message.tool === "todo" && (args as { action?: unknown })?.action !== "read"))
            const runBridged = () =>
              invokeBridgedTool(message.tool, args, rpcCtx, rpcIndex, { allowMutations, initializedTools })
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
            const snapshot = message.tool === ReadTool.id &&
              (metadata.readType === "binary" || (Array.isArray(metadata.snapshots) && metadata.snapshots.length > 0))
            if (attachments?.length || snapshot) evidence[rpcIndex - 1] = { attachments, sources }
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
    ctx.abort.removeEventListener("abort", onAbort)
    await Promise.allSettled([...pendingHostRpcs])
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
    const attachments = evidence.flatMap((result) => result.attachments ?? [])
    const sources = evidence.flatMap((result) => result.sources ?? [])
    return {
      title: params.description ?? `PTC script (${rpcCount} tool calls)`,
      output: sections.join("\n\n"),
      ...(attachments.length ? { attachments } : {}),
      ...(sources.length ? { sources } : {}),
      metadata: {
        rpcCalls: rpcCount,
        availableToolCount: availableTools.length,
        allowMutations,
        hasResult: true,
      },
    }
  },
})
