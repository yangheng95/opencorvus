import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { Worker } from "node:worker_threads"
import { workerURL } from "@/runtime/compiled-binary"
import z from "zod"
import { interactionScreenshots, type InteractionScreenshot } from "@/session/attachment-index"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import { toolFailureText } from "./diagnostic-value"
import { formatNestedHookModifiedInputs, type NestedHookModifiedInputReceipt } from "./dispatcher"
import { createToolExecutionDeadline, observeToolExecutionDeadline } from "./execution-deadline"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { Tool } from "./tool"
import { LIVE_PROGRESS_MIN_INTERVAL_MS, liveOutputPreview } from "./live-metadata-sink"
import { redactInlinePayloads } from "@/util/inline-base64"
import { joinAll } from "@/util/queue"
import { compiledScriptModule } from "./run-script-module"
import {
  MAX_RPC_CALLS, type RpcResponse, type SandboxOutcome, type ScriptInput, type WorkerMessage,
} from "./run-script-protocol"
import {
  DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, isStructuredHostToolError, serializePtcRpcResponse, createBoundedLogBuffer,
  RunScriptWorkerError, RunScriptParams, type ScriptRegistry, isRegistryBinding, describeUnboundScriptTool,
  scriptBindings, isScriptObservation, type ReadSnapshot, type BridgedInvocationOutcome, scriptFileChanges,
  invokeBridgedTool,
} from "./run-script-bridge"
export {
  MAX_PTC_LOG_CHARS, MAX_PTC_RPC_RESPONSE_CHARS, serializePtcRpcResponse, describeUnboundScriptTool,
} from "./run-script-bridge"

export const createRunScriptTool = (registry: ScriptRegistry) =>
  Tool.define("run_script", async (init) => ({
    description: [
      "Run parallel/chained host tools in an isolated QuickJS WASM sandbox (no ambient fs/shell/env/network; call `tools.available()`, `tools.schema(name)`, or `tools.describe(name)` for mounted `tools.<name>` bindings; `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `atob`, `btoa` are built in).",
      "Read-only by default. Set allow_mutations: true for mounted file editors, todo/memory writes, browser/computer actions, work artifacts, and non-readonly MCP/extension tools under the same permissions.",
      "tools.unavailable() lists mounted tools withheld from tools.available() with {name, source, reason}. Writable MCP and extension tools require allow_mutations: true (requires_allow_mutations). Invoke direct_tool_only tools such as MCP Apps at the top level.",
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
      const [{ bindings, availableTools, unavailableTools }, wasmModule] = await joinAll([
        scriptBindings(registry, ctx, allowMutations),
        compiledScriptModule(),
      ])
      const logs = createBoundedLogBuffer()
      const stderrLogs = createBoundedLogBuffer()
      const pendingHostRpcs = new Set<Promise<void>>()
      let mutationRpcQueue: Promise<void> = Promise.resolve()
      const evidence: (Pick<BridgedInvocationOutcome, "attachments" | "sources" | "observedFiles" | "read"> & { screenshots: InteractionScreenshot[] })[] = []
      const edits: unknown[][] = []
      const hookRewrites: (NestedHookModifiedInputReceipt | undefined)[] = []
      const restoreCallerContext = AsyncLocalStorage.snapshot()
      const scriptAbortController = new AbortController()
      const rpcAbortSignal = AbortSignal.any([deadline.signal, scriptAbortController.signal])
      // The durable reader selects the latest whole progress record. A nested
      // edit can publish a diff between log updates on this same tool part.
      let nestedProgress: Parameters<Tool.Context["metadata"]>[0] = {}
      let lastPreview = ""
      const commitProgress = () => {
        const rewrites = hookRewrites.filter((item): item is NestedHookModifiedInputReceipt => item !== undefined)
        const baseMeta = nestedProgress.metadata ?? {}
        const mergedMeta = {
          ...baseMeta,
          ...(lastPreview ? { output: lastPreview } : {}),
          ...(rewrites.length ? { nestedHookModifiedInputs: rewrites } : {}),
        }
        return restoreCallerContext(() =>
          ctx.metadata(Object.keys(mergedMeta).length ? { ...nestedProgress, metadata: mergedMeta } : nestedProgress),
        )
      }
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
          unavailableTools,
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
              if (!binding) throw new Error(describeUnboundScriptTool(message.tool, unavailableTools))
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
              const rawRewrite = result.metadata?.hookModifiedInput
              if (
                isRecord(rawRewrite) &&
                Array.isArray(rawRewrite.modifiedKeys) &&
                rawRewrite.modifiedKeys.every((key) => typeof key === "string") &&
                isRecord(rawRewrite.effectiveInput)
              ) {
                hookRewrites[rpcIndex - 1] = {
                  rpcIndex,
                  tool: message.tool,
                  modifiedKeys: rawRewrite.modifiedKeys,
                  effectiveInput: rawRewrite.effectiveInput,
                }
                commitProgress()
              }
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
      const nestedHookModifiedInputs = hookRewrites.filter(
        (item): item is NestedHookModifiedInputReceipt => item !== undefined,
      )
      const aggregate = files.length > 0 && !isDeepStrictEqual(nestedProgress.metadata?.files, files)
      if (aggregate) {
        // The outer post-tool hook can fail even after the worker succeeds.
        // Keep a complete native patch receipt, including its diff, when it
        // already covers all writes. Otherwise publish the ordered aggregate.
        nestedProgress = { metadata: { files } }
      }
      // Finalize coalesced logs as data without wrapping the caller's reason.
      const finalPreview = outcome?.kind === "aborted" ? outputPreview() : lastPreview
      if (aggregate || nestedHookModifiedInputs.length > 0 || finalPreview !== lastPreview) {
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
      if (nestedHookModifiedInputs.length > 0) {
        sections.push(formatNestedHookModifiedInputs(nestedHookModifiedInputs))
      }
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
          ...(nestedHookModifiedInputs.length ? { nestedHookModifiedInputs } : {}),
        },
      }
    },
  }))
