import releaseVariant from "@jitl/quickjs-singlefile-cjs-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core"
import { transform as transformTypeScript } from "sucrase"
import { parentPort, workerData } from "node:worker_threads"
import {
  PTC_TOOL_NAMES,
  type PtcToolDescriptor,
  type RpcResponse,
  type ScriptInput,
  type SandboxOutcome,
  type WorkerMessage,
} from "./run-script-protocol"

const MAX_ACTIVE_TIMERS = 256
const MAX_SANDBOX_MEMORY_BYTES = 64 * 1024 * 1024
const SANDBOX_WASM_MEMORY_PAGES = MAX_SANDBOX_MEMORY_BYTES / (64 * 1024)
const MAX_SANDBOX_STACK_BYTES = 1024 * 1024

const port = parentPort!
const send = (message: WorkerMessage) => port.postMessage(message)
const pendingResponses = new Map<number, { resolve: (payload: string) => void; reject: (error: Error) => void }>()
port.on("message", (response: RpcResponse) => {
  const pending = pendingResponses.get(response.id)
  if (!pending) return
  pendingResponses.delete(response.id)
  if (response.ok) pending.resolve(response.payload)
  else pending.reject(new Error(response.payload))
})
function invokeHost(id: number, tool: string, argsJson: string): Promise<string> {
  return new Promise((resolve, reject) => {
    pendingResponses.set(id, { resolve, reject })
    send({ kind: "rpc", id, tool, argsJson })
  })
}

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
    throw new Error(`SyntaxError: ${detail}`)
  }
}

function buildSandboxBootstrapJs(availableTools: readonly PtcToolDescriptor[]): string {
  const descriptors = availableTools.map((entry) => ({
    name: String(entry.name),
    source: entry.source,
  }))
  return `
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
      if (typeof name !== "string" || name.length === 0) {
        reject(new TypeError("Tool name must be a non-empty string"));
        return;
      }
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

  const __availableDescriptors = Object.freeze(
    ${JSON.stringify(descriptors)}.map((entry) => Object.freeze({ name: entry.name, source: entry.source }))
  );

  const __toolsObj = {};
  for (let i = 0; i < __availableDescriptors.length; i++) {
    const toolName = __availableDescriptors[i].name;
    if (toolName === "call" || toolName === "available") continue;
    __toolsObj[toolName] = (args) => __callTool(toolName, args);
  }
  Object.defineProperty(__toolsObj, "call", {
    value: (name, args) => __callTool(String(name), args),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(__toolsObj, "available", {
    value: () => __availableDescriptors,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.freeze(__toolsObj);
  const tools = new Proxy(__toolsObj, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === "string" && prop !== "then") {
        return (args) => __callTool(prop, args);
      }
      return undefined;
    },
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
}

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

async function executeSandbox(input: ScriptInput): Promise<SandboxOutcome> {
  const compiledUserFn = compileSandboxUserFunction(input.code)
  const QuickJS = await getQuickJSModule()

  let timedOut = false
  let disposed = false
  let settled = false
  const deadlineAt = input.deadlineAt

  const pendingHostRpcs = new Set<Promise<void>>()
  const activeTimers = new Map<number, ReturnType<typeof setTimeout>>()

  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(MAX_SANDBOX_MEMORY_BYTES)
  runtime.setMaxStackSize(MAX_SANDBOX_STACK_BYTES)
  runtime.setInterruptHandler(() => {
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
                finish({
                  kind: "unserializable",
                  detail: `Return value of type '${typeof dumped}' is not JSON-serializable`,
                })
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

  const masterTimer = setTimeout(
    () => {
      timedOut = true
      finish({ kind: "timeout" })
    },
    Math.max(0, deadlineAt - Date.now()),
  )

  try {
    {
      const hostBridge = vm.newObject()
      const bindHostFn = (name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | void) => {
        const handle = vm.newFunction(name, fn)
        vm.setProp(hostBridge, name, handle)
        handle.dispose()
      }

      bindHostFn("logStdout", (textHandle) => {
        send({ kind: "stdout", text: vm.getString(textHandle) })
      })
      bindHostFn("logStderr", (textHandle) => {
        send({ kind: "stderr", text: vm.getString(textHandle) })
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
      bindHostFn("startRpc", (idHandle, toolHandle, argsJsonHandle) => {
        const id = vm.getNumber(idHandle)
        const toolName = vm.getString(toolHandle)
        const argsJson = vm.getString(argsJsonHandle)
        const rpcPromise = invokeHost(id, toolName, argsJson)
          .then((result) => {
            pendingHostRpcs.delete(rpcPromise)
            sendRpcSettlement(id, true, result)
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

      const resolvedDescriptors: readonly PtcToolDescriptor[] =
        input.availableTools ??
        PTC_TOOL_NAMES.map((name) => ({ name, source: "builtin" as const }))
      const bootstrapEval = vm.evalCode(buildSandboxBootstrapJs(resolvedDescriptors), "sandbox-bootstrap.js")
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

    return await outcomePromise
  } finally {
    disposed = true
    clearTimeout(masterTimer)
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
}

try {
  send({ kind: "outcome", outcome: await executeSandbox(workerData as ScriptInput) })
} catch (error) {
  send({
    kind: "outcome",
    outcome: { kind: "script_error", message: error instanceof Error ? error.message : String(error) },
  })
} finally {
  port.close()
}
