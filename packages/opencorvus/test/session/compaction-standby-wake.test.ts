import { afterEach, expect, spyOn, test } from "bun:test"
import { Database } from "@/storage/db"
import { SessionControlRecordTable } from "@/session/session.sql"
import { withTimeout } from "@/util/await-with-timeout"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionControl } from "@/session/control"
import { SessionLoop } from "@/session/loop"
import { Identifier } from "@/id/id"
import { timelineMessageOrderKey } from "@/timeline/order"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { ensureMissionSession } from "@/mission/session"
import { acquireControlLease, ControlLeaseFenceLostError, releaseControlLease, currentControlLease } from "@/engine/control-lease"
import { Config } from "@/config/config"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { MCP } from "@/mcp"
import { createRuntimeToolOwner } from "@/session/runtime-tool-owner"
import { testRuntimeToolFactories } from "../fixture/runtime-tool-owner"
import { createExactOrchestratorTool } from "@/orchestrator/tools"
import { sendSchedulerMessage } from "@/protocol/scheduler-message"
import { SessionRuntimeContractBusyError, SessionRuntimeContractStore } from "@/session/runtime-contract"
import { persistEstablishedTask } from "../fixture/engine-task"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function withStagedWake(
  run: (session: Session.Info, contract: SessionLoop.SessionRuntimeContract) => Promise<void>,
  inputMessageID?: string,
) {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const config = await Config.get()
      const { schedulerCapability, skillProjection } = await PromptProfileResolver.resolveSchedulerTurnProjection({
        projectDirectory: project.path,
        config,
      })
      const taskID = Identifier.ascending("task")
      const root = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Staged maintenance Task" })
      const now = Date.now()
      persistEstablishedTask({
        taskID,
        rootSession: root,
        now,
        title: "Staged maintenance Task",
        request: "Observe actual staged wake",
        productPillar: "code",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision: schedulerCapability.packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: project.path,
          packageRevisionSHA256: schedulerCapability.packageRevision.packageDigest,
          timeCreated: now,
        }),
      })
      const session = await Session.create({
        kind: "orchestrator",
        parentID: root.id,
        title: "Staged maintenance wake",
      })
      const raw = Object.fromEntries(
        PromptProfileResolver.schedulerRuntimeToolIDs(schedulerCapability).map((toolID) => [
          toolID,
          createExactOrchestratorTool({
            toolID,
            taskID,
            agentSessionID: session.id,
            sendSchedulerMessage,
            dispatchAgents: [...skillProjection.schedulerOnlyAgents, ...skillProjection.projectedAgents],
          }),
        ]),
      )
      const mcp = MCP.createScopedConnectionOwner(`orchestrator:${taskID}:${session.id}`)
      const contract = SessionRuntimeContractStore.set(
        session.id,
        {
          identity: {
            identityKind: "projected-scheduler",
            sessionID: session.id,
            ...schedulerCapability.identity,
            expertSquadID: schedulerCapability.expertSquadID,
            packageRevision: schedulerCapability.packageRevision,
            taskID,
            contractKind: "orchestrator-wake",
            inputMessageID,
            installedAt: Date.now(),
          },
          skillProjection,
          runOnce: true,
          projectDirectory: project.path,
          harnessGrants: PromptProfileResolver.schedulerHarnessGrants({
            taskID,
            capability: schedulerCapability,
            projectedToolIDs: Object.keys(raw),
          }),
          includeMcpTools: false,
          system: [],
          systemMode: "complete",
          resources: {
            mcp,
            tools: createRuntimeToolOwner({
              leaves: testRuntimeToolFactories(raw as any, "projected", { source: "scheduler-projection" }),
            }),
          },
        },
        { armWake: false },
      )
      try {
        await run(session, contract)
      } finally {
        await SessionRuntimeContractStore.dispose(session.id)
      }
    },
  })
}

test.each(["consumed", "failed"])("an expired %s attempt yields its pending control to the current owner", async status => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Expired control" })
    const control = SessionControl.create({ sessionID, kind: "manual_summarize", payload: {} })
    const acquire = (ownerOccurrenceID: string, now: number) => {
      using clock = spyOn(Date, "now").mockReturnValue(now)
      const grant = acquireControlLease({
        target: "session_control", targetID: control.id, ownerOccurrenceID, now, leaseMilliseconds: 10_000,
      })
      if (!grant.acquired) throw new Error("Expected a fresh control lease")
      return { leaseID: grant.lease.id, ownerOccurrenceID, now: grant.lease.time_activated }
    }
    // The dispatch snapshot was valid before the write transaction finally started.
    const previous = acquire("expired-owner", Date.now() - 60_000)
    const settle = (lease: typeof previous) => status === "consumed"
      ? SessionControl.consume({ sessionID, id: control.id, lease })
      : SessionControl.fail({ sessionID, id: control.id, lease, error: "Failed attempt" })
    expect(() => settle(previous)).toThrow(ControlLeaseFenceLostError)
    expect(SessionControl.pending(sessionID)).toEqual([control])
    const current = acquire("current-owner", Date.now())
    expect(() => settle(previous)).toThrow(ControlLeaseFenceLostError)
    const winner = SessionControl.Record.parse(settle(current))
    expect(winner).toMatchObject({ id: control.id, sessionID, status })
    await Database.awaitEffectIdle(10_000)
    Database.close()
    expect(SessionControl.get(control.id)).toEqual(winner)
    expect(currentControlLease("session_control", control.id)).toMatchObject({
      id: current.leaseID, owner_occurrence_id: "current-owner",
    })
  } })
}, 60_000)

test("standby resumes from pending and settled controls while only the selected detail decodes its payload", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Standby control reads" })
    const source = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
      model: { providerID: "test", modelID: "checkpoint" }, time: { created: Date.now() },
    })
    const payload = { source_user_message_id: source.id, details: "x".repeat(128 * 1024) }
    const settled = SessionControl.create({ sessionID, kind: "compaction_request", status: "consumed", payload })
    const selected = SessionControl.create({ sessionID, kind: "manual_summarize", payload })
    SessionControl.create({ sessionID, kind: "compaction_request", payload })
    await Database.awaitEffectIdle(10_000)
    const caller = new AbortController()
    const wait = (waitingControlID?: string) => SessionLoop.TestHooks.waitForUserMessage({
      sessionID, abort: caller.signal, afterOrderKey: timelineMessageOrderKey({ info: source }), waitingControlID,
    })
    try {
      using reads = spyOn(SessionControlRecordTable.payload, "mapFromDriverValue")
      await withTimeout(Promise.all([wait(settled.id), wait()]), 5_000, "standby control conditions")
      expect(SessionControl.get(selected.id)).toEqual(selected)
      expect(reads.mock.calls.map(([value]) => String(value).length)).toEqual([JSON.stringify(payload).length])
    } finally {
      caller.abort()
    }
  } })
}, 60_000)

test("an exact replay and pre-step cancellation settle their own wake before disposal", async () => {
  const input = Identifier.ascending("message")
  await withStagedWake(async ({ id }, contract) => {
    const store = SessionRuntimeContractStore
    let notifications = 0
    const unsubscribe = store.subscribeWake(id, () => { notifications++ })
    try {
      store.admitVisibleWake(id, contract, input)
      store.replayWake(id, contract, input)
      store.admitVisibleWake(id, contract, input)
      expect(notifications).toBe(1)
    } finally {
      unsubscribe()
    }
    await expect(store.finishWake(id, contract, { kind: "returned" }).then(() => input)).resolves.toBe(input)
    await store.dispose(id, contract)
    const next = store.set(id, contract)
    const cause = new Error("cancelled before the first step")
    await expect(store.finishWake(id, next, { kind: "terminated", cause })).rejects.toBe(cause)
    await expect(store.waitForWakeConsumed(id, next)).rejects.toBe(cause)
  }, input)
}, 60_000)

test("the registered standby boundary resumes a newly armed staged wake", async () => {
  await withStagedWake(async (session, contract) => {
    const observed = SessionRuntimeContractStore.hasPendingWake(session.id) ? contract : undefined
    const phases: string[] = []
    const boundary = SessionLoop.TestHooks.installStandbyObserver((sessionID) => {
      expect(sessionID).toBe(session.id)
      phases.push("standby")
      SessionRuntimeContractStore.armPendingWake(session.id, contract)
      phases.push("armed")
    })
    const controller = new AbortController()
    try {
      const standby = await SessionLoop.TestHooks.beginStandby({
        sessionID: session.id,
        abort: controller.signal,
        afterOrderKey: "",
        observedRuntimeContract: observed,
      })
      await Promise.race([
        standby.waitForWake,
        Bun.sleep(1500).then(() => {
          throw Error("The newly armed wake must resume the actual standby")
        }),
      ])
      phases.push("resumed")
      expect({ phases, pending: SessionRuntimeContractStore.hasPendingWake(session.id) }).toEqual({
        phases: ["standby", "armed", "resumed"],
        pending: true,
      })
      const waiting = SessionRuntimeContractStore.waitForWakeConsumed(session.id, contract)
      SessionRuntimeContractStore.consumeWake(session.id)
      expect(SessionRuntimeContractStore.get(session.id)).toBe(contract)
      SessionRuntimeContractStore.settleConsumedWake(session.id)
      await waiting
      SessionRuntimeContractStore.failConsumedWake(session.id, new Error("late failure"))
      await expect(SessionRuntimeContractStore.waitForWakeConsumed(session.id, contract).then(() => "done"))
        .resolves.toBe("done")
    } finally {
      boundary[Symbol.dispose]()
      controller.abort()
    }
  })
})

test("the first wake failure remains authoritative across delivery retry and replacement", async () => {
  await withStagedWake(async ({ id }, first) => {
    const store = SessionRuntimeContractStore
    const failure = new Error("original wake failure")
    const read = () => store.waitForWakeConsumed(id, first).catch((error) => error)
    const waiting = read()
    store.armPendingWake(id, first)
    store.failConsumedWake(id, failure)
    store.failConsumedWake(id, new Error("subscriber failure"))
    store.consumeWake(id)
    store.settleConsumedWake(id)
    expect(await waiting).toBe(failure)
    expect(await read()).toBe(failure)
    expect(() => store.armPendingWake(id, first)).toThrow("pending wake identity changed")
    await expect(store.waitForWakeConsumed(Identifier.ascending("session"), first)).rejects.toThrow(
      "changed before Orchestrator wake settled",
    )
    const second = store.set(id, first)
    expect(store.hasPendingWake(id)).toBe(true)
    const result = store.waitForWakeConsumed(id, second)
    store.consumeWake(id)
    store.settleConsumedWake(id)
    await expect(result.then(() => "settled")).resolves.toBe("settled")
    expect(await read()).toBe(failure)
  })
})

test("disposing a consumed wake releases every waiter and permits the next owner", async () => {
  await withStagedWake(async ({ id }, contract) => {
    const store = SessionRuntimeContractStore
    const wait = () => store.waitForWakeConsumed(id, contract).catch((error) => error)
    store.armPendingWake(id, contract)
    store.consumeWake(id)
    const first = wait()
    const second = wait()
    await store.dispose(id)
    const failure = await wait()
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toBe(`SessionRuntimeContract cleared before pending Orchestrator wake settled for ${id}`)
    expect(await first).toBe(failure)
    expect(await second).toBe(failure)
    const next = store.set(id, {
      ...contract,
      resources: { ...contract.resources, mcp: MCP.createScopedConnectionOwner(`next:${id}`) },
    })
    expect(store.hasPendingWake(id)).toBe(true)
    const cleared = store.waitForWakeConsumed(id, next).catch((error) => error)
    await store.dispose(id, contract)
    expect(store.get(id)).toBe(next)
    await store.dispose(id, next)
    expect((await cleared).message).toBe(failure.message)
    expect(await wait()).toBe(failure)
  })
})

test("runtime disposal drains live uses and joins concurrent requests through physical closure", async () => {
  await withStagedWake(async ({ id }, previous) => {
    const store = SessionRuntimeContractStore
    await store.dispose(id, previous)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const phases: string[] = []
    const mcp = MCP.createScopedConnectionOwner(`drain:${id}`, {
      async onClose() {
        phases.push("closing")
        entered.resolve()
        await release.promise
      },
    })
    const contract = store.set(id, { ...previous, resources: { ...previous.resources, mcp } })
    const turn = store.claimOperation(id, contract, "model turn")
    const write = store.claimMessageWrite(id, contract)
    try {
      const first = store.dispose(id, contract)
      turn[Symbol.dispose]()
      await Promise.resolve()
      expect(mcp.catalogSnapshot().owner_id).toBe(`drain:${id}`)
      phases.push("last write released")
      write[Symbol.dispose]()
      await entered.promise
      const second = store.dispose(id, contract)
      expect(() => store.claimMessageWrite(id, contract)).toThrow(SessionRuntimeContractBusyError)
      expect(() => store.set(id, contract)).toThrow(SessionRuntimeContractBusyError)
      release.resolve()
      await Promise.all([first, second])
      phases.push("both released")
      expect(phases).toEqual(["last write released", "closing", "both released"])
    } finally {
      release.resolve()
      turn[Symbol.dispose]()
      write[Symbol.dispose]()
    }
  })
})

test("a failed connection close settles the wake and remains reserved for a cleanup retry", async () => {
  await withStagedWake(async ({ id }, previous) => {
    const store = SessionRuntimeContractStore
    await store.dispose(id, previous)
    const failure = new Error("interrupted connection close")
    let attempts = 0
    const mcp = MCP.createScopedConnectionOwner(`cleanup:${id}`, {
      async onClose() {
        if (++attempts === 1) throw failure
      },
    })
    const contract = store.set(id, { ...previous, resources: { ...previous.resources, mcp } })
    const wake = store.waitForWakeConsumed(id, contract).catch((error) => error)
    await expect(store.dispose(id, contract)).rejects.toThrow(failure.message)
    expect(await wake).toBe(failure)
    expect(() => store.claimMessageWrite(id, contract)).toThrow(SessionRuntimeContractBusyError)
    await store.dispose(id, contract)
    expect(attempts).toBe(2)
    const next = store.set(id, {
      ...contract, resources: { ...contract.resources, mcp: MCP.createScopedConnectionOwner(`retry:${id}`) },
    })
    expect(store.get(id)).toBe(next)
  })
})

for (const kind of ["assistant", "mission", "orchestrator"] as const) {
  for (const status of ["consumed", "failed", "released", "clock-rollback"] as const) {
    test(`${kind} maintenance wait resumes from the exact ${status} control before its lease deadline`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session =
            kind === "mission"
              ? await ensureMissionSession({
                  missionID: `mission-control-${status}`,
                  defaultCwd: project.path,
                  productPillar: "work",
                  heldExpertSquadIDs: ["base"],
                })
              : await Session.create({ kind, title: "Control settlement wake" })
          const source = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: { providerID: "test", modelID: "checkpoint" },
            time: { created: Date.now() },
          })
          const control = SessionControl.create({
            sessionID: session.id,
            kind: "compaction_request",
            payload: { source_user_message_id: source.id },
          })
          const acquisition = acquireControlLease({
            target: "session_control",
            targetID: control.id,
            ownerOccurrenceID: `foreign-${kind}-${status}`,
            now: Date.now(),
            leaseMilliseconds: 5000,
          })
          if (!acquisition.acquired) throw Error("The real foreign maintenance lease must be acquired")
          const enqueue = () => SessionControl.create({
            sessionID: session.id,
            kind: "manual_summarize",
            payload: { source_user_message_id: source.id },
          })
          const released = status === "released" || status === "clock-rollback"
          const queued = released ? enqueue() : undefined
          const lease = {
            leaseID: acquisition.lease.id,
            ownerOccurrenceID: acquisition.lease.owner_occurrence_id,
          }
          const controller = new AbortController()
          const observations = ["pending"]
          const waiting = SessionLoop.TestHooks.waitForUserMessage({
            sessionID: session.id,
            abort: controller.signal,
            afterOrderKey: timelineMessageOrderKey({ info: source }),
            waitingControlID: control.id,
            wakeAt: acquisition.lease.expires_at,
          }).then(() => {
            observations.push("resumed")
            return SessionControl.get(control.id)
          })
          try {
            const second = queued ?? enqueue()
            expect(SessionControl.pending(session.id).map(item => item.id)).toEqual([control.id, second.id])
            await Bun.sleep(20)
            const releasedAt = status === "clock-rollback" ? acquisition.lease.expires_at - 1 : Date.now()
            if (status === "consumed")
              SessionControl.consume({ id: control.id, sessionID: session.id, lease })
            else if (status === "failed")
              SessionControl.fail({
                id: control.id,
                sessionID: session.id,
                error: "Exact foreign owner failure",
                lease,
              })
            else {
              using clock = spyOn(Date, "now").mockReturnValue(releasedAt)
              releaseControlLease({ target: "session_control", targetID: control.id, ...lease, now: releasedAt })
            }
            observations.push(status)
            const result = await Promise.race([
              waiting,
              Bun.sleep(1500).then(() => {
                throw Error("Maintenance must resume on settlement or handback")
              }),
            ])
            expect(result).toMatchObject({
              id: control.id,
              sessionID: session.id,
              status: released ? "pending" : status,
            })
            const current = currentControlLease("session_control", control.id)!
            expect(current.id).toBe(lease.leaseID)
            if (released) expect(current.expires_at).toBe(releasedAt)
            else expect(current.expires_at).toBeLessThanOrEqual(Date.now())
            expect(observations).toEqual(["pending", status, "resumed"])
            expect(SessionControl.pending(session.id).map(item => item.id)).toEqual(
              released ? [control.id, second.id] : [second.id],
            )
          } finally {
            controller.abort()
            await waiting
          }
        },
      })
    })
  }
}
