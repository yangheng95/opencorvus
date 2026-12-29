import { buildSandboxBootstrapJs } from "./run-script-bootstrap"
import * as acorn from "acorn"
import releaseVariant from "@jitl/quickjs-wasmfile-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
} from "quickjs-emscripten-core"
import { transform as transformTypeScript } from "sucrase"
import { parentPort, workerData } from "node:worker_threads"
import {
  MAX_RPC_CALLS,
  type RpcResponse,
  type ScriptInput,
  type SandboxOutcome,
  type WorkerMessage,
} from "./run-script-protocol"

// Each stream reserves room for one final omission record. Count the
// separators that the host inserts, including between empty console calls.
const LOG_FRAME_BYTES = 256 * 1024
const LOG_NOTICE_BYTES = 128
const RPC_REQUEST_BYTES = 512 * 1024
const MAX_ACTIVE_TIMERS = 256
const MAX_SANDBOX_MEMORY_BYTES = 64 * 1024 * 1024
const SANDBOX_WASM_MEMORY_PAGES = MAX_SANDBOX_MEMORY_BYTES / (64 * 1024)
const MAX_SANDBOX_STACK_BYTES = 1024 * 1024

const port = parentPort!
const send = (message: WorkerMessage) => port.postMessage(message)

function instantiateQuickJS(wasmModule: WebAssembly.Module) {
  // Fixed, private memory enforces the cumulative ceiling and prevents
  // memory growth during execution and garbage collection.
  return newQuickJSWASMModuleFromVariant(newVariant(releaseVariant, {
    wasmModule,
    wasmMemory: new WebAssembly.Memory({
      initial: SANDBOX_WASM_MEMORY_PAGES,
      maximum: SANDBOX_WASM_MEMORY_PAGES,
    }),
  }))
}

type AstNode = {
  type: string
  start: number
  end: number
  async?: boolean
  generator?: boolean
  method?: boolean
  body?: AstNode
  value?: AstNode
  [key: string]: unknown
}

function instrumentInnerAsyncFunctions(jsSource: string): string {
  let ast: AstNode
  try {
    ast = acorn.parse(jsSource, { ecmaVersion: "latest", sourceType: "script" }) as unknown as AstNode
  } catch {
    return jsSource
  }
  // Find the single outer wrapper arrow `(async (tools) => { ... })` so we
  // only wrap user-authored inner async functions, declarations, and methods.
  const firstStmt = Array.isArray(ast.body) ? (ast.body[0] as AstNode | undefined) : undefined
  const outerArrow =
    firstStmt?.type === "ExpressionStatement" &&
    firstStmt.expression &&
    typeof firstStmt.expression === "object" &&
    (firstStmt.expression as AstNode).type === "ArrowFunctionExpression"
      ? (firstStmt.expression as AstNode)
      : undefined

  type Edit = { start: number; end: number; replacement: string; seq: number; side: "open" | "replace" | "close" }
  const edits: Edit[] = []
  let seq = 0
  const methodValueNodes = new WeakSet<object>()

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    const current = node as AstNode
    if (
      (current.type === "MethodDefinition" || (current.type === "Property" && current.method === true)) &&
      current.value &&
      current.value.type === "FunctionExpression" &&
      current.value.async === true &&
      current.value.generator !== true &&
      current.value.body?.type === "BlockStatement"
    ) {
      methodValueNodes.add(current.value)
      const header = jsSource.slice(current.start, current.value.body.start)
      const asyncMatch = /\basync\b/.exec(header)
      if (asyncMatch) {
        const asyncStart = current.start + asyncMatch.index
        const mySeq = seq++
        edits.push({ start: asyncStart, end: asyncStart + asyncMatch[0].length, replacement: "", seq: mySeq, side: "replace" })
        const body = current.value.body
        edits.push({ start: body.start + 1, end: body.start + 1, replacement: " return __ptcTrackPromise((async () => {", seq: mySeq, side: "open" })
        edits.push({ start: body.end - 1, end: body.end - 1, replacement: "})()); ", seq: mySeq, side: "close" })
      }
    } else if (
      current.type === "FunctionDeclaration" &&
      current.async === true &&
      current.generator !== true &&
      current.body?.type === "BlockStatement"
    ) {
      const header = jsSource.slice(current.start, current.body.start)
      const asyncMatch = /\basync\b/.exec(header)
      if (asyncMatch) {
        const asyncStart = current.start + asyncMatch.index
        const mySeq = seq++
        edits.push({ start: asyncStart, end: asyncStart + asyncMatch[0].length, replacement: "", seq: mySeq, side: "replace" })
        const body = current.body
        edits.push({ start: body.start + 1, end: body.start + 1, replacement: " return __ptcTrackPromise((async () => {", seq: mySeq, side: "open" })
        edits.push({ start: body.end - 1, end: body.end - 1, replacement: "})()); ", seq: mySeq, side: "close" })
      }
    } else if (
      (current.type === "ArrowFunctionExpression" || current.type === "FunctionExpression") &&
      current !== outerArrow &&
      !methodValueNodes.has(current) &&
      current.async === true &&
      current.generator !== true
    ) {
      const mySeq = seq++
      edits.push({ start: current.start, end: current.start, replacement: "__ptcTrackAsync(", seq: mySeq, side: "open" })
      edits.push({ start: current.end, end: current.end, replacement: ")", seq: mySeq, side: "close" })
    }

    for (const [key, value] of Object.entries(current)) {
      if (key === "start" || key === "end" || key === "type") continue
      if (value && typeof value === "object") visit(value)
    }
  }

  visit(ast)
  if (edits.length === 0) return jsSource
  // Apply right-to-left. At the same offset, outer openings must end up left of
  // inner openings (apply inner first: higher seq first), while outer closings
  // must end up right of inner closings (apply outer first: lower seq first).
  edits.sort((a, b) => {
    if (b.start !== a.start) return b.start - a.start
    if (b.end !== a.end) return b.end - a.end
    if (a.side === "open" && b.side === "open") return b.seq - a.seq
    if (a.side === "close" && b.side === "close") return a.seq - b.seq
    return a.side === "close" ? -1 : 1
  })
  let output = jsSource
  for (const edit of edits) {
    output = output.slice(0, edit.start) + edit.replacement + output.slice(edit.end)
  }
  return output
}

function compileSandboxUserFunction(userCode: string): string {
  const wrapped = `(async (tools) => {\n${userCode}\n})`
  try {
    const transformed = transformTypeScript(wrapped, { transforms: ["typescript"] }).code
    return instrumentInnerAsyncFunctions(transformed)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`SyntaxError: ${detail}`)
  }
}


function extractQuickJSErrorHandle(
  vm: QuickJSContext,
  errorHandle: QuickJSHandle,
): { message: string; hostRpcId?: number } {
  // Temporarily lift memory limit before formatting an exception so OOM errors can be read cleanly.
  vm.runtime.setMemoryLimit(-1)
  const dumped = vm.dump(errorHandle)
  if (dumped && typeof dumped === "object") {
    const record = dumped as { name?: unknown; message?: unknown; stack?: unknown; __ptcHostRpcId?: unknown }
    const name = typeof record.name === "string" && record.name ? record.name : "Error"
    const message = typeof record.message === "string" ? record.message : ""
    const header = message ? `${name}: ${message}` : name
    const stack = typeof record.stack === "string" ? record.stack.trimEnd() : ""
    const hostRpcId =
      typeof record.__ptcHostRpcId === "number" && Number.isInteger(record.__ptcHostRpcId)
        ? record.__ptcHostRpcId
        : undefined
    const formatted = !stack ? header : stack.startsWith(header) ? stack : `${header}\n${stack}`
    return hostRpcId !== undefined ? { message: formatted, hostRpcId } : { message: formatted }
  }
  return { message: String(dumped) }
}

function dumpQuickJSError(
  vm: QuickJSContext,
  errorHandle: QuickJSHandle,
): { message: string; hostRpcId?: number } {
  try {
    return extractQuickJSErrorHandle(vm, errorHandle)
  } finally {
    errorHandle.dispose()
  }
}

function boundedLog(kind: "stdout" | "stderr") {
  let remaining = LOG_FRAME_BYTES - LOG_NOTICE_BYTES
  let total = 0
  let delivered = 0
  let records = 0
  return {
    push(text: string) {
      const separator = records++ ? 1 : 0
      total += separator + text.length
      if (remaining < separator) return
      remaining -= separator
      const bytes = Buffer.from(text)
      let length = Math.min(bytes.length, remaining)
      while (length && (bytes[length] & 0xc0) === 0x80) length--
      const prefix = length === bytes.length ? text : bytes.toString("utf8", 0, length)
      remaining = length < bytes.length ? 0 : remaining - length
      delivered += separator + prefix.length
      send({ kind, text: prefix })
    },
    flush() {
      if (total > delivered) send({
        kind, text: "[... " + (total - delivered) + " chars truncated from PTC " + kind + " output ...]",
      })
    },
  }
}

async function executeSandbox(input: ScriptInput): Promise<SandboxOutcome> {
  const compiledUserFn = compileSandboxUserFunction(input.code)
  const QuickJS = await instantiateQuickJS(input.wasmModule)

  let timedOut = false
  let settled: SandboxOutcome | undefined
  let drain: (() => void) | undefined
  const deadlineAt = input.deadlineAt

  const stdout = boundedLog("stdout")
  const stderr = boundedLog("stderr")
  const pendingHostRpcs = new Set<number>()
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
  let takeUnhandledRejectionHandle: QuickJSHandle | undefined
  let userPromiseHandle: QuickJSHandle | undefined
  let pendingUserOutcome: SandboxOutcome | undefined

  const { promise: outcomePromise, resolve: resolveOutcome } = Promise.withResolvers<SandboxOutcome>()
  const finish = (outcome: SandboxOutcome) => {
    if (settled) return
    settled = outcome
    resolveOutcome(outcome)
  }

  const settleFromErrorDetail = (detail: { message: string; hostRpcId?: number }) => {
    if (timedOut || Date.now() >= deadlineAt) {
      timedOut = true
      finish({ kind: "timeout" })
      return
    }
    finish({
      kind: "script_error",
      message: detail.message,
      ...(detail.hostRpcId !== undefined ? { hostRpcId: detail.hostRpcId } : {}),
    })
  }

  const handleVmError = (errorHandle: QuickJSHandle) => {
    settleFromErrorDetail(dumpQuickJSError(vm, errorHandle))
  }

  const checkUnhandledRejections = (): boolean => {
    if (settled || !takeUnhandledRejectionHandle) return false
    const result = vm.callFunction(takeUnhandledRejectionHandle, vm.undefined)
    if (result.error) {
      handleVmError(result.error)
      return true
    }
    const obj = result.value
    const foundHandle = vm.getProp(obj, "found")
    const found = Boolean(vm.dump(foundHandle))
    foundHandle.dispose()
    if (!found) {
      obj.dispose()
      return false
    }
    const reasonHandle = vm.getProp(obj, "reason")
    obj.dispose()
    handleVmError(reasonHandle)
    return true
  }

  const tryFinalizePendingOutcome = (): boolean => {
    if (settled || !pendingUserOutcome) return false
    if (pendingHostRpcs.size > 0 || runtime.hasPendingJob()) return false
    if (checkUnhandledRejections()) return true
    finish(pendingUserOutcome)
    return true
  }

  const checkIdleDeadlock = () => {
    if (settled) return
    if (tryFinalizePendingOutcome()) return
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
            if (checkUnhandledRejections()) return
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
    while (!settled) {
      const jobResult = runtime.executePendingJobs(1)
      if (jobResult.error) {
        handleVmError(jobResult.error)
        return
      }
      if (jobResult.value <= 0) break
    }
    checkIdleDeadlock()
  }

  const onResponse = ({ id, ok, payload, errorName }: RpcResponse) => {
    if (!pendingHostRpcs.delete(id)) return
    if (settled) {
      if (pendingHostRpcs.size === 0) drain?.()
      return
    }
    if (!settleRpcHandle) return
    const idHandle = vm.newNumber(id)
    const okHandle = ok ? vm.true : vm.false
    const payloadHandle = vm.newString(payload)
    const errorNameHandle = errorName ? vm.newString(errorName) : vm.undefined
    const callRes = vm.callFunction(settleRpcHandle, vm.undefined, idHandle, okHandle, payloadHandle, errorNameHandle)
    idHandle.dispose()
    payloadHandle.dispose()
    if (errorName) errorNameHandle.dispose()
    if (callRes.error) {
      handleVmError(callRes.error)
      return
    }
    callRes.value.dispose()
    drainJobs()
  }

  port.on("message", onResponse)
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
        stdout.push(vm.getString(textHandle))
      })
      bindHostFn("logStderr", (textHandle) => {
        stderr.push(vm.getString(textHandle))
      })
      bindHostFn("resolveEmpty", () => {
        pendingUserOutcome ??= { kind: "empty" }
      })
      bindHostFn("resolveJson", (rawHandle) => {
        pendingUserOutcome ??= { kind: "json", raw: vm.getString(rawHandle) }
      })
      bindHostFn("unserializable", (detailHandle) => {
        finish({ kind: "unserializable", detail: vm.getString(detailHandle) })
      })
      bindHostFn("reject", (errHandle) => {
        settleFromErrorDetail(extractQuickJSErrorHandle(vm, errHandle))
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
          if (settled || !fireTimerHandle) return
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
        if (id > MAX_RPC_CALLS) throw new Error("PTC exceeded max tool RPC calls (" + MAX_RPC_CALLS + ")")
        if (Buffer.byteLength(toolName) + Buffer.byteLength(argsJson) > RPC_REQUEST_BYTES)
          throw new Error("PTC tool RPC request exceeds " + RPC_REQUEST_BYTES + " bytes")
        send({ kind: "rpc", id, tool: toolName, argsJson })
        pendingHostRpcs.add(id)
      })

      const bootstrapEval = vm.evalCode(
        buildSandboxBootstrapJs(input.availableTools, input.unavailableTools), "sandbox-bootstrap.js",
      )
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
          takeUnhandledRejectionHandle = vm.getProp(bridgeObj, "takeUnhandledRejection")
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
    stdout.flush()
    stderr.flush()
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
    takeUnhandledRejectionHandle?.dispose()
    vm.dispose()
    runtime.dispose()
    // Only success waits for outstanding receipts. On failure the host needs
    // the outcome first so it can abort those calls and await their cleanup.
    if (pendingHostRpcs.size && (settled?.kind === "json" || settled?.kind === "empty")) {
      await new Promise<void>(resolve => { drain = resolve })
    }
    port.off("message", onResponse)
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
