import { AsyncLocalStorage } from "node:async_hooks"
import { Worker } from "node:worker_threads"
import z from "zod"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { CapabilityRules } from "@/capability/rules"
import type { Message } from "@/session/message"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import { ArtifactReadTool, ArtifactSearchTool } from "./artifact-catalog"
import { CodeIntelTool } from "./code-intel"
import { ExternalCodeSearchTool } from "./codesearch"
import { ContinuousGoalTools } from "./continuous-goal"
import { DelegateAgentTool } from "./delegate-agent"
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

import {
  MAX_RPC_CALLS,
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
} as const satisfies Record<PtcToolName, Tool.Info>

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Async JavaScript/TypeScript body. Await tools.name(args) or tools.call(name, args) to receive {title, output, metadata}. The output is text. Return a JSON-serializable value or use console.log().",
    ),
  timeout_ms: z
    .number()
    .int()
    .min(500)
    .max(MAX_TIMEOUT_MS)
    .optional()
    .describe("Execution timeout in milliseconds (default 30000, max 120000)."),
  description: z.string().min(1).max(200).optional().describe("Short summary of what this script computes."),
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

export function resolveAvailablePtcTools(ctx: Tool.Context): PtcToolDescriptor[] {
  const descriptors: PtcToolDescriptor[] = []
  const seen = new Set<string>()
  for (const name of PTC_TOOL_NAMES) {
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

async function invokeBridgedTool(
  toolName: string,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
): Promise<BridgedInvocationOutcome> {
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
  if (!isToolPermittedOnExecutionSurface(toolName, ctx)) {
    throw new Error(`Tool '${toolName}' is not available on the current execution surface`)
  }
  const builtinName = toolName as PtcToolName
  const toolInfo = PTC_ALLOWED_TOOLS[builtinName]
  const initialized = await toolInfo.init({ agentID: ctx.agent, resultConsumer: "script" })
  const assertReadOnlyPtcAction = (candidateArgs: unknown) => {
    if (
      !isWorkspaceReadOnlyBuiltin(builtinName, candidateArgs) ||
      (builtinName === "todo" && (candidateArgs as { action?: unknown })?.action !== "read")
    ) {
      throw new Error(`Tool '${builtinName}' only permits read-only observation actions inside run_script`)
    }
  }
  assertReadOnlyPtcAction(rawArgs)
  const parsedArgs = initialized.parameters.parse(rawArgs)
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
  const effectiveArgs = initialized.parameters.parse(beforeHookOutput.args)
  assertReadOnlyPtcAction(effectiveArgs)
  const bridgedCtx: Tool.Context = {
    ...ctx,
    callID: bridgedCallID,
  }
  const run = async () => initialized.execute(effectiveArgs as never, bridgedCtx)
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
}

export const RunScriptTool = Tool.define("run_script", {
  description: [
    "Programmatic Tool Calling (PTC) Code Mode runs parallel or chained read-only tools in a QuickJS WebAssembly sandbox without direct file, shell, environment or network access.",
    `Built-ins subject to the current execution surface: ${PTC_TOOL_NAMES.map((name) => `tools.${name}`).join(", ")}.`,
    "Use only observation actions (todo: read, process: list/output, delegate_agent: list/wait). tools.available() lists active names and sources, including read-only MCP and extension tools.",
    "Each awaited call returns {title, output, metadata}. For a single file snapshot, read metadata.source.filename, .size and .url. For a batch, metadata.snapshots lists the original indices and sources.",
    "For Office calculations use const {output} = await tools.work_artifact_inspect({profile, source_url: source.url, source_filename: source.filename}), then const report = JSON.parse(output). Read report.content.data and report.inspection in that same call.",
    "The host attaches media and original source references from snapshot reads in call order, even for a compact script summary.",
    `Each script can make at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches. Return partial results and continuation cursors when more work is needed.`,
  ].join("\n"),
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const availableTools = resolveAvailablePtcTools(ctx)
    const logs: string[] = []
    const stderrLogs: string[] = []
    const pendingHostRpcs = new Set<Promise<void>>()
    const evidence: Pick<BridgedInvocationOutcome, "attachments" | "sources">[] = []
    const restoreCallerContext = AsyncLocalStorage.snapshot()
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
    // The first terminal event owns the outcome. Even cancellation waits for
    // physical thread exit and every already-started authoritative host call.
    const terminate = (terminal: SandboxOutcome) => {
      if (outcome || exited) return
      outcome = terminal
      void worker.terminate().catch((error) => {
        workerError = error
      })
    }
    const onAbort = () => terminate({ kind: "aborted" })
    const masterTimer = setTimeout(() => terminate({ kind: "timeout" }), timeoutMs)
    const exitCode = await new Promise<number>((resolve) => {
      worker.on("error", (error) => {
        workerError = error
      })
      worker.once("exit", (code) => {
        exited = true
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
            const result = await invokeBridgedTool(message.tool, args, ctx, rpcIndex)
            if (exited || outcome) return
            const { title, output, metadata, attachments, sources } = result
            respond(true, JSON.stringify({ title, output, metadata }))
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
    const stdoutSection = logs.length ? `Stdout:\n${logs.join("\n")}` : undefined
    const stderrSection = stderrLogs.length ? `Stderr:\n${stderrLogs.join("\n")}` : undefined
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
        sections.push(`Result:\n${rendered}`)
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
        hasResult: true,
      },
    }
  },
})
