import { describe, expect, test } from "bun:test"
import * as Lifecycle from "../src/server/stop"

describe("runtime cancellation and listener quiescence", () => {
  test("joins the actual listener and runtime after cancellation, returning the canonical handoff", async () => {
    const phases: string[] = []
    const finishRuntime = Promise.withResolvers<void>()
    const canonical = { sessions: 2, toolParts: 2, releaseHandoff(commit = true) { phases.push(`release:${commit}`) } }
    const result = await Lifecycle.settleRuntimeAndQuiesceListener({
      async settle(ready) {
        phases.push("settlement:start")
        ready()
        phases.push("cancellation:requested")
        await finishRuntime.promise
        phases.push("settlement:joined")
        return canonical
      },
      async quiesce() {
        phases.push("listener:drained")
        finishRuntime.resolve()
      },
    })
    expect(result).toBe(canonical)
    await result.releaseHandoff()
    expect(phases).toEqual(["settlement:start", "cancellation:requested", "listener:drained", "settlement:joined", "release:true"])
  })

  test("joins runtime after listener failure and rolls back the exact returned handoff", async () => {
    const phases: string[] = []
    const listenerFailed = Promise.withResolvers<void>()
    const finishRuntime = Promise.withResolvers<void>()
    const failure = new Error("listener failed")
    const operation = Lifecycle.settleRuntimeAndQuiesceListener({
      async settle(ready) {
        ready()
        await finishRuntime.promise
        phases.push("runtime:joined")
        return { releaseHandoff(commit = true) { phases.push(`release:${commit}`) } }
      },
      async quiesce() { phases.push("listener:failed"); listenerFailed.resolve(); throw failure },
    }).catch((error) => error)
    await listenerFailed.promise
    finishRuntime.resolve()
    expect(await operation).toBe(failure)
    expect(phases).toEqual(["listener:failed", "runtime:joined", "release:false"])
  })

  test("joins the listener when runtime settlement rejects after cancellation", async () => {
    const phases: string[] = []
    const entered = Promise.withResolvers<void>()
    const runtime = Promise.withResolvers<never>()
    const listener = Promise.withResolvers<void>()
    const failure = new Error("runtime failed")
    const operation = Lifecycle.settleRuntimeAndQuiesceListener({
      settle(ready) { ready(); return runtime.promise },
      async quiesce() { entered.resolve(); await listener.promise; phases.push("listener:joined") },
    }).catch((error) => error)
    await entered.promise
    runtime.reject(failure)
    listener.resolve()
    expect(await operation).toBe(failure)
    expect(phases).toEqual(["listener:joined"])
  })

  test("returns both listener and runtime failures after both owners settle", async () => {
    const listenerFailure = new Error("listener failed")
    const runtimeFailure = new Error("runtime failed")
    const runtime = Promise.withResolvers<never>()
    const result = await Lifecycle.settleRuntimeAndQuiesceListener({
      settle(ready) { ready(); return runtime.promise },
      async quiesce() { runtime.reject(runtimeFailure); throw listenerFailure },
    }).catch((error) => error)
    expect(result).toBeInstanceOf(AggregateError)
    expect(result.errors).toEqual([listenerFailure, runtimeFailure])
  })

  test("retains a rollback failure with the original listener failure", async () => {
    const failure = new Error("listener failed")
    const rollbackFailure = new Error("rollback failed")
    const commits: boolean[] = []
    const result = await Lifecycle.settleRuntimeAndQuiesceListener({
      async settle(ready) { ready(); return { async releaseHandoff(commit = true) { commits.push(commit); throw rollbackFailure } } },
      async quiesce() { throw failure },
    }).catch((error) => error)
    expect(result).toBeInstanceOf(AggregateError)
    expect(result.errors).toEqual([failure, rollbackFailure])
    expect(commits).toEqual([false])
  })

  test("returns the exact settlement failure before cancellation readiness", async () => {
    const failure = new Error("runtime admission failed")
    const result = await Lifecycle.settleRuntimeAndQuiesceListener({
      async settle() { throw failure },
      async quiesce() { return },
    }).catch((error) => error)
    expect(result).toBe(failure)
  })

  test("preserves the original timeout failure after joining the pending stop owner", async () => {
    const phases: string[] = []
    const timedOut = Promise.withResolvers<void>()
    const stop = Promise.withResolvers<void>()
    const result = Lifecycle.stopServerWithTimeout({
      async stop() { await stop.promise; phases.push("stop:joined") },
      timeoutMilliseconds: 10,
      onTimeout() { phases.push("timeout:detected"); timedOut.resolve() },
      onStopError(error) { throw error },
    }).catch((error) => { phases.push("caller:failed"); return error })
    await timedOut.promise
    stop.resolve()
    expect((await result).message).toBe("Server stop timed out after 10ms")
    expect(phases).toEqual(["timeout:detected", "stop:joined", "caller:failed"])
  })

  test("retains a late stop rejection alongside the original timeout", async () => {
    const timedOut = Promise.withResolvers<void>()
    const stop = Promise.withResolvers<void>()
    const failure = new Error("stop rejected after timeout")
    const errors: unknown[] = []
    const result = Lifecycle.stopServerWithTimeout({
      stop: () => stop.promise,
      timeoutMilliseconds: 10,
      onTimeout() { timedOut.resolve() },
      onStopError(error) { errors.push(error) },
    }).catch((error) => error)
    await timedOut.promise
    stop.reject(failure)
    const outcome = await result
    expect(outcome).toBeInstanceOf(AggregateError)
    expect(outcome.errors.map((error: Error) => error.message)).toEqual(["Server stop timed out after 10ms", failure.message])
    expect(errors).toEqual([failure])
  })

  test("returns the timeout callback error together with the original timeout after the stop joins", async () => {
    const stop = Promise.withResolvers<void>()
    const callbackFailure = new Error("timeout diagnostic failed")
    const phases: string[] = []
    const result = await Lifecycle.stopServerWithTimeout({
      async stop() { await stop.promise; phases.push("stop:joined") },
      timeoutMilliseconds: 10,
      onTimeout() { queueMicrotask(() => stop.resolve()); throw callbackFailure },
      onStopError(error) { throw error },
    }).catch((error) => error)
    expect(result).toBeInstanceOf(AggregateError)
    expect(result.errors.map((error: Error) => error.message)).toEqual(["Server stop timed out after 10ms", callbackFailure.message])
    expect(phases).toEqual(["stop:joined"])
  })

  test("rejects non-positive, non-finite, or overflowing stop timeouts with RangeError before calling stop", async () => {
    let invocations = 0
    const results: string[] = []
    for (const timeoutMilliseconds of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
      const outcome = await Lifecycle.stopServerWithTimeout({
        stop() {
          invocations += 1
        },
        timeoutMilliseconds,
        onStopError() {},
        onTimeout() {},
      }).then(
        () => "resolved",
        (error) => (error instanceof RangeError ? "RangeError" : String(error)),
      )
      results.push(outcome)
    }
    expect({ invocations, results }).toEqual({
      invocations: 0,
      results: ["RangeError", "RangeError", "RangeError", "RangeError", "RangeError"],
    })
  })
})

test("physically stopped listeners release their original handoff and expose the shared cleanup error", async () => {
  const committed: boolean[] = []
  const failure = new Lifecycle.ListenerSettlementError(true, [new Error("mDNS unpublish failed")])
  const joined = Lifecycle.settleRuntimeAndQuiesceListener({
    async settle(ready) {
      ready()
      return { releaseHandoff(commit = true) { committed.push(commit) } }
    },
    async quiesce() { throw failure },
  })
  await expect(joined).rejects.toBe(failure)
  expect(committed).toEqual([true])
  expect(failure).toMatchObject({ listenerStopped: true, errors: [expect.objectContaining({ message: "mDNS unpublish failed" })] })
})

test("a failed multicast DNS withdrawal remains a cleanup failure even if destruction succeeds", async () => {
  const { createMDNSPublisher } = await import("@/server/mdns")
  const phases: string[] = []
  const publisher = createMDNSPublisher(() => ({
    publish: () => ({ on() {} }),
    unpublishAll() { phases.push("withdraw"); throw new Error("withdraw failed") },
    destroy() { phases.push("destroy") },
  }))
  expect(publisher.publish(8765)).toBe(true)
  expect(publisher.unpublish()).toBe(false)
  expect(phases).toEqual(["withdraw", "destroy"])
})

test("the listener and direct stop share the exact physical cleanup failure", async () => {
  const { Server } = await import("@/server/server")
  const { ServeRuntimeMemoryMetrics } = await import("@/runtime/memory-metrics")
  const { spyOn } = await import("bun:test")
  // Loopback listeners skip multicast publication. Fail a cleanup resource
  // that the real listener always owns, after releasing its registration.
  const register = ServeRuntimeMemoryMetrics.register
  using registration = spyOn(ServeRuntimeMemoryMetrics, "register").mockImplementationOnce(provider => {
    const release = register(provider)
    return () => {
      release()
      throw new Error("metrics withdrawal failed")
    }
  })
  const server = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
  const transfer = Server.beginRuntimeTransfer(server)
  const error = await transfer.quiesced.catch((failure: unknown) => failure)
  expect(error).toBeInstanceOf(Lifecycle.ListenerSettlementError)
  expect(error).toMatchObject({ listenerStopped: true, message: expect.stringContaining("metrics withdrawal failed") })
  await expect(server.stop(true)).rejects.toBe(error)
}, 60_000)
