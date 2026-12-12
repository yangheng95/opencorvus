import { AsyncLocalStorage } from "node:async_hooks"
import { Worker } from "node:worker_threads"
import z from "zod"
import { harnessGrantedRefs } from "@/capability/harness-projection"
import { CapabilityRules } from "@/capability/rules"
import { PermissionAuthority } from "@/permission/authority"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import { CodeIntelTool } from "./code-intel"
import { GlobTool } from "./glob"
import { SearchCodeTool } from "./grep"
import { ListTool } from "./ls"
import { MemoryTool } from "./memory"
import { ReadTool } from "./read"
import { TodoTool } from "./todo"
import { Tool } from "./tool"

import {
  MAX_RPC_CALLS,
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

const PTC_ALLOWED_TOOLS = {
  read: ReadTool,
  glob: GlobTool,
  search_code: SearchCodeTool,
  list: ListTool,
  code_intel: CodeIntelTool,
  todo: TodoTool,
  memory: MemoryTool,
} as const satisfies Record<PtcToolName, unknown>

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Async JavaScript/TypeScript body executed inside an in-memory QuickJS WebAssembly sandbox (no filesystem, shell, environment, or network access). Access host read-only tools via `await tools.read(...)`, `await tools.glob(...)`, `await tools.search_code(...)`, `await tools.list(...)`, `await tools.code_intel(...)`, `await tools.todo({ action: 'read' })`, `await tools.memory({ action: 'project_read' | 'session_read' | 'search' | 'get' | 'list' | 'history_search' | 'history_context', ... })`, and return a JSON-serializable value or log via console.log().",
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

async function invokeBridgedTool(
  toolName: PtcToolName,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
) {
  if (CapabilityRules.evaluate(toolName, "*", ctx.executionSurface.permission).action === "deny") {
    throw new Error(`Tool '${toolName}' is denied by the current execution surface`)
  }
  const activeOnSurface = ctx.executionSurface.toolIDs.includes(toolName)
  const grantedOnHarness = ctx.executionSurface.harness_projection
    ? harnessGrantedRefs(ctx.executionSurface.harness_projection, "execute").some(
        (ref) => ref.kind === "tool" && ref.local_ref === toolName,
      )
    : false
  if (!activeOnSurface && !grantedOnHarness) {
    throw new Error(`Tool '${toolName}' is not available on the current execution surface`)
  }
  const toolInfo = PTC_ALLOWED_TOOLS[toolName]
  const initialized = await toolInfo.init({ agentID: ctx.agent })
  const bridgedCallID = `${ctx.callID ?? "ptc"}:ptc:${rpcIndex}`
  const assertReadOnlyPtcAction = (candidateArgs: unknown) => {
    if (
      !isWorkspaceReadOnlyBuiltin(toolName, candidateArgs) ||
      (toolName === "todo" && (candidateArgs as { action?: unknown })?.action !== "read")
    ) {
      throw new Error(`Tool '${toolName}' only permits read-only observation actions inside run_script`)
    }
  }
  assertReadOnlyPtcAction(rawArgs)
  const parsedArgs = initialized.parameters.parse(rawArgs)
  const beforeHookOutput = await Plugin.trigger(
    "tool.execute.before",
    { tool: toolName, sessionID: ctx.sessionID, callID: bridgedCallID },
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
      toolName,
      args: effectiveArgs,
    },
    run,
  )
  await Plugin.trigger(
    "tool.execute.after",
    { tool: toolName, sessionID: ctx.sessionID, callID: bridgedCallID, args: effectiveArgs },
    executed,
  )
  return executed
}

export const RunScriptTool = Tool.define("run_script", {
  description: `Programmatic Tool Calling (PTC) runner: execute an async JS/TS script inside an in-memory QuickJS WebAssembly sandbox (no filesystem, shell, environment, or network access) that orchestrates batch calls to host read-only tools (\`tools.read\`, \`tools.glob\`, \`tools.search_code\`, \`tools.list\`, \`tools.code_intel\`, \`tools.todo({ action: "read" })\`, \`tools.memory\`), filtering and aggregating results before returning one compact summary. Binary attachments from successful reads accompany the result in call order, even when the script returns only a summary. Each script can make at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches. Return partial results and continuation cursors when more work is needed.`,
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const logs: string[] = []
    const stderrLogs: string[] = []
    const pendingHostRpcs = new Set<Promise<void>>()
    const media: Pick<Awaited<ReturnType<typeof invokeBridgedTool>>, "attachments" | "sources">[] = []
    const restoreCallerContext = AsyncLocalStorage.snapshot()
    let rpcCount = 0
    let outcome: SandboxOutcome | undefined
    let workerError: Error | undefined
    let exited = false
    const worker = new Worker(new URL("./run-script-worker.ts", import.meta.url), {
      workerData: { code: params.code, deadlineAt: Date.now() + timeoutMs } satisfies ScriptInput,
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
            if (!Object.hasOwn(PTC_ALLOWED_TOOLS, message.tool))
              throw new Error(`Tool '${message.tool}' is not permitted inside run_script`)
            const args: unknown = JSON.parse(message.argsJson)
            const result = await invokeBridgedTool(message.tool as PtcToolName, args, ctx, rpcIndex)
            if (exited || outcome) return
            const { title, output, metadata, attachments, sources } = result
            // Keep media on the host. Script-authored JSON cannot create file parts,
            // and concurrent reads can finish in a different order from their calls.
            respond(true, JSON.stringify({ title, output, metadata }))
            if (attachments?.length) media[rpcIndex - 1] = { attachments, sources }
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
    return {
      title: params.description ?? `PTC script (${rpcCount} tool calls)`,
      output: sections.join("\n\n"),
      ...(media.length ? {
        attachments: media.flatMap((result) => result.attachments ?? []),
        sources: media.flatMap((result) => result.sources ?? []),
      } : {}),
      metadata: {
        rpcCalls: rpcCount,
        hasResult: true,
      },
    }
  },
})
