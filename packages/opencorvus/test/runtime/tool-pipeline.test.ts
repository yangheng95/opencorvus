import { expect, test } from "bun:test"
import { setImmediate } from "node:timers/promises"
import { tool } from "ai"
import z from "zod"
import { createToolExecutionBatchMonitor, executeCollectedToolCalls, startSpeculativeToolExecution } from "@/runtime/tool-pipeline"
import { bindToolExecutionMode, ToolResultDelivery } from "@/tool/execution-mode"
import { SessionStatus } from "@/session/status"
import { Identifier } from "@/id/id"

function batch(ids: string[], execute: (id: string) => Promise<string>) {
  const controller = new AbortController()
  const monitor = createToolExecutionBatchMonitor({ idleMs: 5000, signal: controller.signal })
  return {
    controller,
    input: {
      messages: [],
      monitor,
      calls: ids.map((id) => ({ toolName: "read_record", toolCallId: id, input: { id } })),
      tools: {
        read_record: tool({ inputSchema: z.object({ id: z.string() }), execute: ({ id }) => execute(id) }),
      },
      onCompleted() {},
      onError() {},
    },
    [Symbol.dispose]: () => monitor.dispose(),
  }
}

test.each(["stream", "batch"] as const)("a speculative read receives its %s owner's original cancellation", async phase => {
  using run = batch(["early"], async id => id)
  const { calls, monitor } = run.input
  const owner = phase === "stream" ? run.controller : monitor.monitor
  owner.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
  const release = Promise.withResolvers<void>()
  const read = startSpeculativeToolExecution({
    call: calls[0]!, messages: [], externalAbort: run.controller.signal,
    execute: async (_args, { abortSignal }) => {
      await release.promise
      abortSignal!.throwIfAborted()
      return "read completed"
    },
  })
  const result = phase === "batch" ? executeCollectedToolCalls({
    ...run.input, speculativeExecutions: new Map([["early", read]]),
  }) : undefined
  await setImmediate()
  const reason = new Error("Owner withdrew the read")
  owner.abort(reason)
  release.resolve()
  const settled = await read.promise
  if (result) expect((await result).fatalError).toBe(reason)
  expect(settled).toEqual({ ok: false, error: reason })
  if (!settled.ok) expect(settled.error).toBe(reason)
})

test("a Session monitor stop retains the accepted read as the final receipt", async () => {
  using run = batch(["read", "write"], async id => id)
  const sessionID = Identifier.ascending("session")
  const unregister = SessionStatus.registerActivityMonitor(sessionID, run.input.monitor.monitor)
  const reason = new DOMException("Session retired", "AbortError")
  const admissions: string[] = []
  const write = bindToolExecutionMode(tool({
    inputSchema: z.object({ id: z.string() }), execute: async ({ id }) => id,
  }), "serialized")
  try {
    const result = await executeCollectedToolCalls({
      ...run.input,
      calls: [run.input.calls[0]!, { ...run.input.calls[1]!, toolName: "write" }],
      tools: { ...run.input.tools, write },
      beforeExecute(call) { admissions.push(call.toolCallId) },
      onCompleted() { SessionStatus.abortActivityMonitor(sessionID, reason) },
    })
    expect({ admissions, receipts: result.outcomes.map(call => [call.toolCallId, call.status]) })
      .toEqual({ admissions: ["read"], receipts: [["read", "completed"]] })
    expect(result.fatalError).toBe(reason)
  } finally {
    unregister()
  }
})

test("a stopped batch retires pending speculative reads under the Session reason", async () => {
  using run = batch(["pending"], async id => id)
  const reason = new Error("Stop before admission")
  const read = startSpeculativeToolExecution({
    call: run.input.calls[0]!, externalAbort: run.controller.signal, messages: [],
    execute: async (_args, { abortSignal }) => {
      await setImmediate()
      abortSignal!.throwIfAborted()
      return "complete"
    },
  })
  run.input.monitor.monitor.abort(reason)
  const result = await executeCollectedToolCalls({
    ...run.input, speculativeExecutions: new Map([["pending", read]]),
  })
  const settled = await read.promise
  expect(settled.ok ? settled.value : settled.error).toBe(reason)
  expect(result.fatalError).toBe(reason)
})

test.each(["completed", "error"] as const)("a stop during speculative cleanup retains the %s receipt and first terminal reason", async status => {
  using run = batch(["local"], async id => id)
  const cancellation = new Error("Stop during cleanup")
  const failure = new Error("Admission failed")
  const sequence: string[] = []
  const leftover = startSpeculativeToolExecution({
    call: { ...run.input.calls[0]!, toolCallId: "remote" },
    externalAbort: run.controller.signal, messages: [],
    execute: async (_args, { abortSignal }) => {
      await new Promise<void>(resolve => abortSignal!.addEventListener("abort", () => resolve(), { once: true }))
      sequence.push("cleanup")
      run.controller.abort(cancellation)
      abortSignal!.throwIfAborted()
      return "remote"
    },
  })
  const result = await executeCollectedToolCalls({
    ...run.input, speculativeExecutions: new Map([["remote", leftover]]),
    beforeExecute: () => status === "error" ? { error: failure, fatal: true } : undefined,
    onCompleted() { sequence.push("completed") },
    onError() { sequence.push("error") },
  })
  sequence.push("returned")
  expect(sequence).toEqual([status, "cleanup", "returned"])
  expect(result.outcomes).toMatchObject([{ toolCallId: "local", status }])
  expect(result.fatalError).toBe(status === "error" ? failure : cancellation)
})

test("only accepted reads publish observations before the next serialized wave", async () => {
  using run = batch(["accepted", "rejected", "later", "write"], async id => id)
  const published: string[] = []
  const read = tool({
    inputSchema: z.object({ id: z.string() }),
    execute: async ({ id }, { context }) => {
      if (!(context instanceof ToolResultDelivery)) throw new Error("Missing call delivery")
      context.onDelivered(() => published.push(id))
      return id
    },
  })
  const write = bindToolExecutionMode(tool({
    inputSchema: z.object({ id: z.string() }),
    execute: async () => [...published].sort(),
  }), "serialized")
  const [first] = run.input.calls
  const early = startSpeculativeToolExecution({
    call: first!, execute: read.execute!, messages: [], externalAbort: run.controller.signal,
  })
  expect(await early.promise).toEqual({ ok: true, value: "accepted" })
  const failure = new Error("receipt rejected")
  const result = await executeCollectedToolCalls({
    ...run.input,
    calls: run.input.calls.map(call => call.toolCallId === "write" ? { ...call, toolName: "write" } : call),
    tools: { read_record: read, write },
    speculativeExecutions: new Map([["accepted", early]]),
    onCompleted(call) {
      if (call.toolCallId === "rejected") throw failure
    },
  })
  expect(result.outcomes).toMatchObject([
    { status: "completed", output: "accepted" },
    { status: "error", error: failure },
    { status: "completed", output: "later" },
    { status: "completed", output: ["accepted", "later"] },
  ])
})

test("receipt-dependent calls see sibling commits and preceding revisions while results retain request order", async () => {
  const committed: string[] = []
  using run = batch(["one", "slow", "two", "bad"], async (id) => {
    if (id === "bad") throw Error("read failed")
    return id
  })
  const revision = bindToolExecutionMode(tool({
    inputSchema: z.object({ id: z.string() }),
    execute: async () => committed.slice().sort(),
  }), "after_siblings")
  const result = await executeCollectedToolCalls({
    ...run.input,
    calls: run.input.calls.map((call, index) => index % 2 === 0 ? { ...call, toolName: "revision" } : call),
    tools: { ...run.input.tools, revision },
    async onCompleted(call) {
      await setImmediate()
      committed.push(call.toolCallId)
    },
    async onError(call) {
      await setImmediate()
      committed.push(call.toolCallId)
    },
  })
  expect(result.outcomes).toMatchObject([
    { toolCallId: "one", output: ["bad", "slow"] },
    { toolCallId: "slow", status: "completed" },
    { toolCallId: "two", output: ["bad", "one", "slow"] },
    { toolCallId: "bad", status: "error" },
  ])
})

test("a rejected preflight receipt propagates the write failure with the original reason delivered once", async () => {
  using run = batch(["first"], async (id) => id)
  const warning = new Error("repeated call")
  const writeError = new Error("receipt persistence failed")
  const seen: unknown[] = []
  const result = executeCollectedToolCalls({
    ...run.input,
    beforeExecute: () => ({ error: warning }),
    onError(_, error) {
      seen.push(error)
      throw writeError
    },
  })
  await expect(result).rejects.toBe(writeError)
  expect(seen).toEqual([warning])
})

test("a failed error receipt settles after its already running peer commits", async () => {
  const events: string[] = []
  const writeError = new Error("write failed")
  const peerCommitted = Promise.withResolvers<void>()
  using run = batch(["bad", "slow"], async (id) => {
    if (id === "bad") throw new Error("read failed")
    await setImmediate()
    return "ready"
  })
  const result = executeCollectedToolCalls({
    ...run.input,
    onCompleted(call, output) {
      events.push(`${call.toolCallId}:${output}`)
      peerCommitted.resolve()
    },
    onError(call) {
      events.push(call.toolCallId)
      throw writeError
    },
  }).finally(() => events.push("settled"))
  await expect(result).rejects.toBe(writeError)
  await peerCommitted.promise
  expect(events).toEqual(["bad", "slow:ready", "settled"])
})

test("delivery faults settle every accepted observation and preserve their order", async () => {
  using run = batch(["one"], async id => id)
  const published: string[] = []
  const faults = [new Error("First observation"), new Error("Last observation")]
  const result = executeCollectedToolCalls({
    ...run.input,
    tools: { read_record: tool({
      inputSchema: z.object({ id: z.string() }),
      execute: async ({ id }, { context }) => {
        if (!(context instanceof ToolResultDelivery)) throw new Error("Expected batch delivery")
        context.onDelivered(() => { throw faults[0] })
        context.onDelivered(() => published.push("observed " + id))
        context.onDelivered(() => { throw faults[1] })
        return id
      },
    }) },
    onCompleted(call) { published.push("accepted " + call.toolCallId) },
    onError(call) { published.push("failed " + call.toolCallId) },
  })
  await expect(result).rejects.toMatchObject({ name: "AggregateError", errors: faults })
  expect(published).toEqual(["accepted one", "observed one"])
})

test("multiple rejected receipts retain failure identities in request order", async () => {
  const failures = [new Error("first write"), new Error("second write")]
  using run = batch(["first", "second"], async (id) => {
    if (id === "first") await setImmediate()
    throw new Error(id)
  })
  const result = executeCollectedToolCalls({
    ...run.input,
    onError(call) {
      throw failures[call.toolCallId === "first" ? 0 : 1]
    },
  })
  await expect(result).rejects.toMatchObject({ name: "AggregateError", errors: failures })
})

test("a fatal preflight settlement stops the batch at the offending call", async () => {
  using run = batch(["first", "second", "third"], async (id) => id)
  const cause = new Error("stale binding")
  const result = await executeCollectedToolCalls({
    ...run.input,
    beforeExecute: (call) => call.toolCallId === "second" ? { error: cause } : undefined,
    onError: () => ({ fatal: true }),
  })
  expect(result.fatalError).toBe(cause)
  expect(result.outcomes).toMatchObject([{ status: "error", toolCallId: "second", error: cause }])
})

test("batch outcomes carry the persisted result and failure text that the caller committed", async () => {
  using run = batch(["ok", "bad"], async (id) => {
    if (id === "bad") throw new Error("raw failure")
    return "raw output"
  })
  const persistedFailure = new Error("raw failure\n\n<system-reminder>\nnote\n</system-reminder>")
  const result = await executeCollectedToolCalls({
    ...run.input,
    onCompleted: (_, output) => `${output}\n\n<system-reminder>\nnote\n</system-reminder>`,
    onError: () => ({ error: persistedFailure }),
  })
  expect(result.outcomes).toEqual([
    {
      status: "completed",
      toolCallId: "ok",
      toolName: "read_record",
      input: { id: "ok" },
      output: "raw output\n\n<system-reminder>\nnote\n</system-reminder>",
    },
    { status: "error", toolCallId: "bad", toolName: "read_record", input: { id: "bad" }, error: persistedFailure },
  ])
})

test.each(["verdict", "rejection", "execution", "publication"] as const)(
  "a concurrent stop preserves a separate %s failure and the original caller reason", async phase => {
    const stop = new Error("Stop the batch")
    const fault = new Error("Failed to open the file")
    using run = batch(["item"], async id => {
      if (phase === "execution") {
        run.controller.abort(stop)
        throw fault
      }
      return id
    })
    const receipts: unknown[] = []
    const result = await executeCollectedToolCalls({
      ...run.input,
      beforeExecute() {
        if (phase === "execution" || phase === "publication") return
        run.controller.abort(stop)
        if (phase === "rejection") throw fault
        return { error: fault }
      },
      onCompleted() {
        run.controller.abort(stop)
        throw fault
      },
      onError(_call, error) { receipts.push(error) },
    })
    expect(receipts).toEqual([fault])
    expect(result.outcomes).toMatchObject([{ status: "error", toolCallId: "item", error: fault }])
    expect(result.fatalError).toBe(stop)
  },
)

test("parallel rejection and cancellation keep their exact owners even with identical messages", async () => {
  const stop = new Error("Closed")
  const fault = new Error("Closed")
  const ready = Promise.withResolvers<void>()
  using run = batch(["read", "cancelled"], async id => {
    if (id === "cancelled") {
      run.controller.abort(stop)
      ready.resolve()
      throw stop
    }
    await ready.promise
    throw fault
  })
  const result = await executeCollectedToolCalls(run.input)
  expect(result.fatalError).toBe(stop)
  expect(result.outcomes.map(item => item.toolCallId)).toEqual(["read"])
  const [read] = result.outcomes
  expect(read?.status === "error" && read.error).toBe(fault)
})

test("aborting a batch commits each returned receipt and retains the original cancellation", async () => {
  const started = Promise.withResolvers<void>()
  const released: string[] = []
  const cancellation = new DOMException("Stopped", "AbortError")
  using run = batch(["first", "second"], async (id) => {
    if (id === "second") started.resolve()
    await setImmediate()
    released.push(id)
    return id
  })
  const persisted: string[] = []
  const pending = executeCollectedToolCalls({
    ...run.input,
    async onCompleted(call, output) {
      await setImmediate()
      const receipt = `${call.toolCallId}:${output}`
      persisted.push(receipt)
      return receipt
    },
  })
  await started.promise
  run.controller.abort(cancellation)
  const result = await pending
  expect(result.fatalError).toBe(cancellation)
  expect(released).toEqual(["first", "second"])
  expect(persisted.sort()).toEqual(["first:first", "second:second"])
  expect(result.outcomes).toMatchObject([
    { status: "completed", toolCallId: "first", output: "first:first" },
    { status: "completed", toolCallId: "second", output: "second:second" },
  ])
})
