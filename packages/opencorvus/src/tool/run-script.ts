import releaseVariant from "@jitl/quickjs-singlefile-cjs-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import { CodeIntelTool } from "./code-intel"
import { GlobTool } from "./glob"
import { SearchCodeTool } from "./grep"
import { ListTool } from "./ls"
import { ReadTool } from "./read"
import { Tool } from "./tool"

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000
const MAX_RPC_CALLS = 100
const MAX_ACTIVE_TIMERS = 256
const MAX_SANDBOX_MEMORY_BYTES = 64 * 1024 * 1024
const SANDBOX_WASM_MEMORY_PAGES = MAX_SANDBOX_MEMORY_BYTES / (64 * 1024)
const MAX_SANDBOX_STACK_BYTES = 1024 * 1024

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
} as const

type PtcToolName = keyof typeof PTC_ALLOWED_TOOLS

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Async JavaScript/TypeScript body executed inside an in-memory QuickJS WebAssembly sandbox (no filesystem, shell, environment, or network access). Access host read-only tools via `await tools.read(...)`, `await tools.glob(...)`, `await tools.search_code(...)`, `await tools.list(...)`, `await tools.code_intel(...)`, and return a JSON-serializable value or log via console.log().",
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

let quickJSModulePromise: Promise<QuickJSWASMModule> | undefined

function getQuickJSModule(): Promise<QuickJSWASMModule> {
  if (!quickJSModulePromise) {
    // Fixed initial === maximum linear WebAssembly.Memory (64 MiB virtual pages, demand-paged by the OS):
    // 1. Enforces a real hard ceiling against cumulative multi-chunk allocations (since Emscripten lacks malloc_usable_size);
    // 2. Prevents mid-execution memory.grow(), avoiding QuickJS Emscripten GC teardown assertions on growth.
    const boundedVariant = newVariant(releaseVariant, {
      wasmMemory: new WebAssembly.Memory({
        initial: SANDBOX_WASM_MEMORY_PAGES,
        maximum: SANDBOX_WASM_MEMORY_PAGES,
      }),
    })
    quickJSModulePromise = newQuickJSWASMModuleFromVariant(boundedVariant).catch((error) => {
      quickJSModulePromise = undefined
      throw error
    })
  }
  return quickJSModulePromise
}

function compileSandboxUserFunction(userCode: string): string {
  const wrapped = `(async (tools) => {\n${userCode}\n})`
  try {
    return transformTypeScript(wrapped, { transforms: ["typescript"] }).code
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`PTC run_script failed: SyntaxError: ${detail}`)
  }
}

const SANDBOX_BOOTSTRAP_JS = `
(function(__host) {
  function __formatArg(value) {
    if (typeof value === "string") return value;
    if (value instanceof Error) {
      const header = (value.name || "Error") + (value.message ? ": " + value.message : "");
      return value.stack ? (value.stack.startsWith(header) ? value.stack : header + "\\n" + value.stack) : header;
    }
    if (typeof value === "object" && value !== null) {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }

  function __formatArgs(args) {
    const out = [];
    for (let i = 0; i < args.length; i++) out.push(__formatArg(args[i]));
    return out.join(" ");
  }

  function __formatError(err) {
    if (err instanceof Error) {
      const name = err.name || "Error";
      const msg = err.message || "";
      const header = msg ? name + ": " + msg : name;
      const stack = typeof err.stack === "string" ? err.stack.trimEnd() : "";
      if (!stack) return header;
      return stack.startsWith(header) ? stack : header + "\\n" + stack;
    }
    return String(err);
  }

  globalThis.console = Object.freeze({
    log: (...args) => __host.logStdout(__formatArgs(args)),
    info: (...args) => __host.logStdout(__formatArgs(args)),
    debug: (...args) => __host.logStdout(__formatArgs(args)),
    warn: (...args) => __host.logStderr(__formatArgs(args)),
    error: (...args) => __host.logStderr(__formatArgs(args)),
  });

  let __nextTimerId = 1;
  const __timers = new Map();

  globalThis.setTimeout = function setTimeout(callback, delayMs) {
    if (typeof callback !== "function") {
      throw new TypeError("setTimeout callback must be a function");
    }
    const id = __nextTimerId++;
    __timers.set(id, callback);
    try {
      __host.scheduleTimer(id, Number(delayMs) || 0);
    } catch (err) {
      __timers.delete(id);
      throw err;
    }
    return id;
  };

  globalThis.clearTimeout = function clearTimeout(id) {
    const numeric = Number(id);
    if (!Number.isFinite(numeric)) return;
    __timers.delete(numeric);
    __host.cancelTimer(numeric);
  };

  let __nextRpcId = 1;
  const __pendingRpcs = new Map();

  function __callTool(name, args) {
    return new Promise((resolve, reject) => {
      let argsJson;
      try {
        argsJson = JSON.stringify(args === undefined ? {} : args);
      } catch (err) {
        reject(new Error("Tool '" + name + "' arguments must be JSON-serializable: " + __formatError(err)));
        return;
      }
      if (argsJson === undefined) {
        argsJson = "{}";
      }
      const id = __nextRpcId++;
      __pendingRpcs.set(id, { resolve, reject });
      __host.startRpc(id, name, argsJson);
    });
  }

  const tools = Object.freeze({
    read: (args) => __callTool("read", args),
    glob: (args) => __callTool("glob", args),
    search_code: (args) => __callTool("search_code", args),
    list: (args) => __callTool("list", args),
    code_intel: (args) => __callTool("code_intel", args),
  });

  function settleRpc(id, ok, payload) {
    const entry = __pendingRpcs.get(id);
    if (!entry) return;
    __pendingRpcs.delete(id);
    if (ok) {
      try {
        entry.resolve(JSON.parse(payload));
      } catch (err) {
        entry.reject(new Error("Failed to decode host tool response: " + __formatError(err)));
      }
      return;
    }
    entry.reject(new Error(payload));
  }

  function fireTimer(id) {
    const callback = __timers.get(id);
    if (!callback) return;
    __timers.delete(id);
    callback();
  }

  function runUserFn(userFn) {
    const promise = Promise.resolve().then(() => userFn(tools));
    promise.then(
      (value) => {
        if (value === undefined) {
          __host.resolveEmpty();
          return;
        }
        let serialized;
        try {
          serialized = JSON.stringify(value);
        } catch (err) {
          __host.unserializable(__formatError(err));
          return;
        }
        if (serialized === undefined) {
          __host.unserializable("Return value of type '" + typeof value + "' is not JSON-serializable");
          return;
        }
        __host.resolveJson(serialized);
      },
      (err) => {
        __host.reject(err);
      },
    );
    return promise;
  }

  return { settleRpc, fireTimer, runUserFn };
})
`

function formatQuickJSErrorHandle(vm: QuickJSContext, errorHandle: QuickJSHandle): string {
  // Temporarily lift memory limit before formatting an exception so OOM errors can be read cleanly.
  vm.runtime.setMemoryLimit(-1)
  const dumped = vm.dump(errorHandle)
  if (dumped && typeof dumped === "object") {
    const record = dumped as { name?: unknown; message?: unknown; stack?: unknown }
    const name = typeof record.name === "string" && record.name ? record.name : "Error"
    const message = typeof record.message === "string" ? record.message : ""
    const header = message ? `${name}: ${message}` : name
    const stack = typeof record.stack === "string" ? record.stack.trimEnd() : ""
    if (!stack) return header
    return stack.startsWith(header) ? stack : `${header}\n${stack}`
  }
  return String(dumped)
}

function dumpQuickJSError(vm: QuickJSContext, errorHandle: QuickJSHandle): string {
  try {
    return formatQuickJSErrorHandle(vm, errorHandle)
  } finally {
    errorHandle.dispose()
  }
}

async function invokeBridgedTool(
  toolName: PtcToolName,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
): Promise<{ title: string; output: string; metadata: unknown }> {
  const toolInfo = PTC_ALLOWED_TOOLS[toolName]
  const initialized = await toolInfo.init({ agentID: ctx.agent })
  const parsedArgs = initialized.parameters.parse(rawArgs)
  const run = async () => initialized.execute(parsedArgs as never, ctx)
  // Every bridged tool call crosses the canonical PermissionAuthority when project context exists.
  let projectID: string | undefined
  try {
    projectID = Instance.project.id
  } catch {
    projectID = undefined
  }
  const executed = projectID
    ? await PermissionAuthority.authorizeAndExecute(
        {
          projectID,
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          toolCallID: `${ctx.callID}:ptc:${rpcIndex}`,
          providerKind: "builtin",
          providerID: "builtin",
          toolName,
          args: parsedArgs,
        },
        run,
      )
    : await run()
  return {
    title: executed.title,
    output: executed.output,
    metadata: executed.metadata,
  }
}

type SandboxOutcome =
  | { kind: "empty" }
  | { kind: "json"; raw: string }
  | { kind: "unserializable"; detail: string }
  | { kind: "script_error"; message: string }
  | { kind: "aborted" }
  | { kind: "timeout" }

export const RunScriptTool = Tool.define("run_script", {
  description:
    `Programmatic Tool Calling (PTC) runner: execute an async JS/TS script inside an in-memory QuickJS WebAssembly sandbox (no filesystem, shell, environment, or network access) that orchestrates batch calls to host read-only tools (\`tools.read\`, \`tools.glob\`, \`tools.search_code\`, \`tools.list\`, \`tools.code_intel\`), filtering and aggregating results before returning one compact summary. Each script can make at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches. Return partial results and continuation cursors when more work is needed.`,
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const compiledUserFn = compileSandboxUserFunction(params.code)
    const QuickJS = await getQuickJSModule()

    const logs: string[] = []
    const stderrLogs: string[] = []
    let rpcCount = 0
    let aborted = ctx.abort.aborted
    let timedOut = false
    let disposed = false
    let settled = false
    const deadlineAt = Date.now() + timeoutMs

    const pendingHostRpcs = new Set<Promise<void>>()
    const activeTimers = new Map<number, ReturnType<typeof setTimeout>>()

    const runtime = QuickJS.newRuntime()
    runtime.setMemoryLimit(MAX_SANDBOX_MEMORY_BYTES)
    runtime.setMaxStackSize(MAX_SANDBOX_STACK_BYTES)
    runtime.setInterruptHandler(() => {
      if (aborted) return true
      if (timedOut || Date.now() >= deadlineAt) {
        timedOut = true
        return true
      }
      return false
    })

    const vm = runtime.newContext()
    let settleRpcHandle: QuickJSHandle | undefined
    let fireTimerHandle: QuickJSHandle | undefined
    let runUserFnHandle: QuickJSHandle | undefined
    let userPromiseHandle: QuickJSHandle | undefined

    let resolveOutcome!: (outcome: SandboxOutcome) => void
    const outcomePromise = new Promise<SandboxOutcome>((resolve) => {
      resolveOutcome = resolve
    })

    const finish = (outcome: SandboxOutcome) => {
      if (settled) return
      settled = true
      resolveOutcome(outcome)
    }

    const settleFromErrorDetail = (detail: string) => {
      if (aborted) {
        finish({ kind: "aborted" })
        return
      }
      if (timedOut || Date.now() >= deadlineAt) {
        timedOut = true
        finish({ kind: "timeout" })
        return
      }
      finish({ kind: "script_error", message: detail })
    }

    const handleVmError = (errorHandle: QuickJSHandle) => {
      settleFromErrorDetail(dumpQuickJSError(vm, errorHandle))
    }

    const checkIdleDeadlock = () => {
      if (settled || disposed) return
      if (pendingHostRpcs.size === 0 && activeTimers.size === 0 && !runtime.hasPendingJob()) {
        if (userPromiseHandle) {
          runtime.setMemoryLimit(-1)
          const promiseState = vm.getPromiseState(userPromiseHandle)
          if (promiseState.type === "rejected") {
            handleVmError(promiseState.error)
            return
          }
          if (promiseState.type === "fulfilled") {
            const valueHandle = promiseState.value
            try {
              if (vm.typeof(valueHandle) === "undefined") {
                finish({ kind: "empty" })
              } else {
                const dumped = vm.dump(valueHandle)
                const serialized = JSON.stringify(dumped)
                if (serialized === undefined) {
                  finish({ kind: "unserializable", detail: `Return value of type '${typeof dumped}' is not JSON-serializable` })
                } else {
                  finish({ kind: "json", raw: serialized })
                }
              }
            } catch (error) {
              finish({
                kind: "unserializable",
                detail: error instanceof Error ? error.message : String(error),
              })
            } finally {
              valueHandle.dispose()
            }
            return
          }
        }
        finish({
          kind: "unserializable",
          detail: "PTC script exited without settling a result promise",
        })
      }
    }

    const drainJobs = () => {
      while (!disposed && !settled) {
        const jobResult = runtime.executePendingJobs(1)
        if (jobResult.error) {
          handleVmError(jobResult.error)
          return
        }
        if (jobResult.value <= 0) break
      }
      checkIdleDeadlock()
    }

    const sendRpcSettlement = (id: number, ok: boolean, payload: string) => {
      if (disposed || settled || !settleRpcHandle) return
      const idHandle = vm.newNumber(id)
      const okHandle = ok ? vm.true : vm.false
      const payloadHandle = vm.newString(payload)
      const callRes = vm.callFunction(settleRpcHandle, vm.undefined, idHandle, okHandle, payloadHandle)
      idHandle.dispose()
      payloadHandle.dispose()
      if (callRes.error) {
        handleVmError(callRes.error)
        return
      }
      callRes.value.dispose()
      drainJobs()
    }

    const onAbort = () => {
      aborted = true
      finish({ kind: "aborted" })
    }
    ctx.abort.addEventListener("abort", onAbort, { once: true })

    const masterTimer = setTimeout(() => {
      timedOut = true
      finish({ kind: "timeout" })
    }, timeoutMs)

    try {
      if (aborted) {
        finish({ kind: "aborted" })
      } else {
        const hostBridge = vm.newObject()
        const bindHostFn = (name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | void) => {
          const handle = vm.newFunction(name, fn)
          vm.setProp(hostBridge, name, handle)
          handle.dispose()
        }

        bindHostFn("logStdout", (textHandle) => {
          logs.push(vm.getString(textHandle))
        })
        bindHostFn("logStderr", (textHandle) => {
          stderrLogs.push(vm.getString(textHandle))
        })
        bindHostFn("resolveEmpty", () => {
          finish({ kind: "empty" })
        })
        bindHostFn("resolveJson", (rawHandle) => {
          finish({ kind: "json", raw: vm.getString(rawHandle) })
        })
        bindHostFn("unserializable", (detailHandle) => {
          finish({ kind: "unserializable", detail: vm.getString(detailHandle) })
        })
        bindHostFn("reject", (errHandle) => {
          settleFromErrorDetail(formatQuickJSErrorHandle(vm, errHandle))
        })
        bindHostFn("scheduleTimer", (idHandle, delayHandle) => {
          const id = vm.getNumber(idHandle)
          const rawDelay = vm.getNumber(delayHandle)
          if (activeTimers.size >= MAX_ACTIVE_TIMERS) {
            throw new Error(`PTC exceeded max concurrent timers (${MAX_ACTIVE_TIMERS})`)
          }
          const clampedDelay = Number.isFinite(rawDelay) ? Math.max(0, Math.min(rawDelay, 2_147_483_647)) : 0
          const timer = setTimeout(() => {
            activeTimers.delete(id)
            if (disposed || settled || !fireTimerHandle) return
            const numHandle = vm.newNumber(id)
            const fireRes = vm.callFunction(fireTimerHandle, vm.undefined, numHandle)
            numHandle.dispose()
            if (fireRes.error) {
              handleVmError(fireRes.error)
              return
            }
            fireRes.value.dispose()
            drainJobs()
          }, clampedDelay)
          activeTimers.set(id, timer)
        })
        bindHostFn("cancelTimer", (idHandle) => {
          const id = vm.getNumber(idHandle)
          const existing = activeTimers.get(id)
          if (existing) {
            clearTimeout(existing)
            activeTimers.delete(id)
          }
        })
        const scheduleRpcError = (id: number, message: string) => {
          const pending = Promise.resolve()
            .then(() => {
              pendingHostRpcs.delete(pending)
              sendRpcSettlement(id, false, message)
            })
            .finally(() => {
              pendingHostRpcs.delete(pending)
            })
          pendingHostRpcs.add(pending)
        }
        bindHostFn("startRpc", (idHandle, toolHandle, argsJsonHandle) => {
          const id = vm.getNumber(idHandle)
          const toolName = vm.getString(toolHandle)
          const argsJson = vm.getString(argsJsonHandle)

          rpcCount += 1
          const currentRpcIndex = rpcCount
          if (currentRpcIndex > MAX_RPC_CALLS) {
            scheduleRpcError(id, `PTC exceeded max tool RPC calls (${MAX_RPC_CALLS})`)
            return
          }
          if (!(toolName in PTC_ALLOWED_TOOLS)) {
            scheduleRpcError(id, `Tool '${toolName}' is not permitted inside run_script`)
            return
          }

          let parsedArgs: unknown
          try {
            parsedArgs = JSON.parse(argsJson)
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            scheduleRpcError(id, `Invalid JSON arguments for tool '${toolName}': ${detail}`)
            return
          }

          const rpcPromise = invokeBridgedTool(toolName as PtcToolName, parsedArgs, ctx, currentRpcIndex)
            .then((result) => {
              pendingHostRpcs.delete(rpcPromise)
              sendRpcSettlement(id, true, JSON.stringify(result))
            })
            .catch((error) => {
              pendingHostRpcs.delete(rpcPromise)
              sendRpcSettlement(id, false, error instanceof Error ? error.message : String(error))
            })
            .finally(() => {
              pendingHostRpcs.delete(rpcPromise)
            })
          pendingHostRpcs.add(rpcPromise)
        })

        const bootstrapEval = vm.evalCode(SANDBOX_BOOTSTRAP_JS, "sandbox-bootstrap.js")
        if (bootstrapEval.error) {
          hostBridge.dispose()
          handleVmError(bootstrapEval.error)
        } else {
          const bootstrapFn = bootstrapEval.value
          const initRes = vm.callFunction(bootstrapFn, vm.undefined, hostBridge)
          bootstrapFn.dispose()
          hostBridge.dispose()

          if (initRes.error) {
            handleVmError(initRes.error)
          } else {
            const bridgeObj = initRes.value
            settleRpcHandle = vm.getProp(bridgeObj, "settleRpc")
            fireTimerHandle = vm.getProp(bridgeObj, "fireTimer")
            runUserFnHandle = vm.getProp(bridgeObj, "runUserFn")
            bridgeObj.dispose()

            const userEval = vm.evalCode(compiledUserFn, "run_script.js")
            if (userEval.error) {
              handleVmError(userEval.error)
            } else {
              const userFnHandle = userEval.value
              if (vm.typeof(userFnHandle) !== "function") {
                userFnHandle.dispose()
                finish({
                  kind: "script_error",
                  message: "SyntaxError: script body did not compile to an executable function",
                })
              } else {
                const startRes = vm.callFunction(runUserFnHandle, vm.undefined, userFnHandle)
                userFnHandle.dispose()
                if (startRes.error) {
                  handleVmError(startRes.error)
                } else {
                  userPromiseHandle = startRes.value
                  drainJobs()
                }
              }
            }
          }
        }
      }

      const outcome = await outcomePromise

      const stdoutSection = logs.length ? `Stdout:\n${logs.join("\n")}` : undefined
      const stderrSection = stderrLogs.length ? `Stderr:\n${stderrLogs.join("\n")}` : undefined
      const diagnostic = (message: string) => [message, stdoutSection, stderrSection].filter(Boolean).join("\n\n")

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
        metadata: {
          rpcCalls: rpcCount,
          hasResult: true,
        },
      }
    } finally {
      disposed = true
      clearTimeout(masterTimer)
      ctx.abort.removeEventListener("abort", onAbort)
      for (const timer of activeTimers.values()) clearTimeout(timer)
      activeTimers.clear()
      // Lift memory cap before GC/teardown so QuickJS never aborts freeing cycles after OOM.
      runtime.setMemoryLimit(-1)
      runtime.removeInterruptHandler()
      userPromiseHandle?.dispose()
      settleRpcHandle?.dispose()
      fireTimerHandle?.dispose()
      runUserFnHandle?.dispose()
      vm.dispose()
      runtime.dispose()
      if (pendingHostRpcs.size > 0) {
        await Promise.allSettled([...pendingHostRpcs])
      }
    }
  },
})
