import { afterEach, expect, test } from "bun:test"
import {
  TaskMessageProtocolBridgeTestHooks, awaitTaskMessageProtocolBridgeIdle, withSessionBridgePublication,
} from "@/orchestrator/protocol/message-bridge"
import {
  acquireDetachedDispatchSettlementGate, detachDispatchExecution,
  DispatchRepositoryInspectionError, inspectDispatchRepository,
} from "@/orchestrator/dispatch-agent-tool"
import { Instance } from "@/project/instance"
import { Identifier } from "@/id/id"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("same-directory relays settle the exact publication while shutdown owns unclaimed failures", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const a = Identifier.ascending("session")
    const b = Identifier.ascending("session")
    const failure = new Error("first publication")
    const orphan = new Error("unclaimed")
    const barrier = Promise.withResolvers<void>()
    const relay = TaskMessageProtocolBridgeTestHooks.trackLifecycle
    const publish = (id: string, name: string, delivery: Promise<void>) =>
      withSessionBridgePublication(id, async () => {
        void relay(delivery, project.path, id)
        return name
      })
    const results = Promise.allSettled([
      publish(a, "first", barrier.promise), publish(b, "peer", Promise.resolve()), publish(a, "next", Promise.resolve()),
    ])
    barrier.reject(failure)
    expect(await results).toEqual([
      { status: "rejected", reason: failure }, { status: "fulfilled", value: "peer" }, { status: "fulfilled", value: "next" },
    ])
    await expect(relay(Promise.reject(orphan), project.path)).rejects.toBe(orphan)
    await expect(awaitTaskMessageProtocolBridgeIdle()).rejects.toBe(orphan)
  } })
})

test("a missing Task root produces a typed repository inspection failure", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: () => {
    expect(() => inspectDispatchRepository(Identifier.ascending("task"))).toThrow(DispatchRepositoryInspectionError)
  } })
})

for (const boundary of ["reservation", "project"] as const) {
  test(`detached ${boundary} rejection releases the caller's forwarding subscription`, async () => {
    const gate = boundary === "reservation" ? acquireDetachedDispatchSettlementGate() : undefined
    const signal = new AbortController().signal
    const listener = () => {}
    const released: string[] = []
    signal.addEventListener("abort", listener)
    try {
      const pending = detachDispatchExecution({
        async execute() { throw new Error("unexpected execution") },
        async runDetached() { throw new Error("project initialization rejected") },
        runDetachedRecovery: run => run(),
        committedLineage: new Promise(() => {}),
        async deliver() {},
        onDeliveryFailure({ error }) { throw error },
        onPipelineOwnerCleanupFailure({ error }) { throw error },
        disposeForwarding() {
          signal.removeEventListener("abort", listener)
          released.push(boundary)
        },
      })
      await expect(pending).rejects.toThrow(boundary === "reservation"
        ? "Detached dispatch admission is closed for runtime settlement" : "project initialization rejected")
      expect(released).toEqual([boundary])
    } finally {
      gate?.[Symbol.dispose]()
    }
  })
}
