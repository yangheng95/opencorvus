import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { readWindowsHelperMarker } from "@/shell/process-supervisor/windows-transfer"
import { resolveWindowsHelper } from "@/shell/process-supervisor/windows-helper"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import { observeWindowsRequest, WindowsSupervisorFailure } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { z } from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Instance } from "@/project/instance"
import { Identifier } from "@/id/id"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { Lock, withKeyedLock } from "@/util/lock"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { mandatoryTaskIDs, trackLiveHandle } from "@/shell/process-supervisor/registry"
import { taskProcessReadLease } from "@/shell/process-supervisor/task-leases"
import { defaultSpawnGatedShell, spawnNativeCommand } from "@/shell/process-supervisor/spawn"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { isWorkspaceAutoAdmitted } from "@/permission/authority-policy"
import { SessionLoop } from "@/session/prompt"
import {
  awaitTaskMessageProtocolBridgeIdle,
  TaskMessageProtocolBridgeTestHooks,
} from "@/orchestrator/protocol/message-bridge"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("synchronous keyed re-entry observes the reservation and runs after its predecessor", async () => {
  const locks = new Map<string, Promise<unknown>>()
  const order: string[] = []
  let nested!: Promise<void>
  await withKeyedLock(locks, "same", async () => {
    expect(locks.has("same")).toBe(true)
    nested = withKeyedLock(locks, "same", async () => {
      order.push("second")
    })
    await Promise.resolve()
    order.push("first")
  })
  await nested
  expect(order).toEqual(["first", "second"])
})

test("detached checkpoint readers queue behind the next physical writer after nested preview", async () => {
  const id = Identifier.ascending("session")
  const root = path.resolve(Global.Path.data, "checkpoints", id)
  const start = Promise.withResolvers<void>()
  const order: string[] = []
  let descendant!: Promise<void>
  await FileCheckpoints.revertFiles(id, [{ filePath: path.join(root, "unused"), existedBefore: true }], {
    paths: [],
    async apply() {
      expect(await FileCheckpoints.list(id)).toEqual([])
      descendant = start.promise.then(async () => {
        await FileCheckpoints.list(id)
        order.push("detached")
      })
      return undefined
    },
  })
  {
    using writer = await Lock.write("file-checkpoint:" + Filesystem.normalizeForCompare(root))
    start.resolve()
    await Bun.sleep(40)
    order.push("writer")
  }
  await descendant
  expect(order).toEqual(["writer", "detached"])
})

test("nested hooks preserve both registrations and release the inner scope independently", async () => {
  const seen: string[] = []
  const step = (n: number) => SessionLoop.TestHooks.fireStepHook("session", { step: n, turn: "continue" })
  await SessionLoop.withStepHook(
    "session",
    ({ step }) => {
      seen.push("outer" + step)
    },
    async () => {
      await step(1)
      await SessionLoop.withStepHook(
        "session",
        ({ step }) => {
          seen.push("inner" + step)
        },
        () => step(2),
      )
      await step(3)
    },
  )
  expect(seen).toEqual(["outer1", "outer2", "inner2", "outer3"])
})

test("standard shell authorization requires active project authority", () => {
  expect(() =>
    isWorkspaceAutoAdmitted({
      mode: "workspace_auto",
      providerKind: "builtin",
      toolName: "bash",
      effectClass: "process",
      scope: {
        resource: { scope_type: "shell", parse_mode: "ast", working_directory: process.cwd(), safety_tier: "standard" },
      },
    }),
  ).toThrow("No context found for instance")
})

test("an already cancelled parent delivers the original cancellation once", async () => {
  const signal = AbortSignal.abort(new Error("cancel during preparation"))
  const session = { id: Identifier.ascending("session"), directory: process.cwd() }
  const events: string[] = []
  using bridge = SubagentRuntime.bridgeAbortSignal({
    signal,
    session,
    resolveOrigin: SubagentRuntime.createCancellationOriginResolver({
      signal,
      targetSessionID: session.id,
      fallback: {
        actor: "orchestrator",
        source: "orchestrator.abort_cascade",
        surface: "orchestrator",
        reason: "cancel during preparation",
      },
    }),
    cancelSession({ origin }) {
      if (!origin.targetSessionID) throw new Error("Expected a cancellation target session")
      events.push(origin.targetSessionID)
    },
  })
  expect(events).toEqual([session.id])
  await bridge.trigger()
  expect(events).toEqual([session.id])
})

test("the physical cancellation barrier retires mutation ownership and a checkpoint joins delayed cleanup", async () => {
  const task = Identifier.ascending("task")
  const read = await taskProcessReadLease(task, "mandatory")
  const child = await spawnNativeCommand({
    executable: process.execPath,
    args: ["-e", "setTimeout(() => {}, 20000)"],
  }).catch((error) => {
    read.finishRegistration()
    throw error
  })
  const output = Promise.withResolvers<void>()
  const joined = Promise.withResolvers<void>()
  const events: string[] = []
  const requests: { deadline: number | undefined; disposal: Promise<void> }[] = []
  const deadlineAt = Date.now() + PROCESS_SETTLEMENT_TIMEOUT_MS
  const outputSettled = child.outputSettled.then(async () => {
    await output.promise
    events.push("output")
  })
  const handle = trackLiveHandle(
    {},
    {
      ...child,
      exited: child.exited.then((code) => {
        events.push("exited")
        return code
      }),
      outputSettled,
      settled: Promise.all([child.settled, outputSettled]).then(() => undefined),
      dispose(deadline) {
        // Cancellation and checkpoint can legitimately have identical deadlines.
        const disposal = child.dispose(deadline)
        requests.push({ deadline, disposal })
        if (requests.length === 2) joined.resolve()
        return disposal
      },
    },
    task,
  )
  read.finishRegistration(handle)
  try {
    expect(mandatoryTaskIDs()).toContain(task)
    await ProcessSupervisor.withTaskCancellationBarrier(
      task,
      async () => {
        events.push("committed")
        expect(ProcessSupervisor.taskMetricsSnapshot(task).live).toBe(1)
      },
      { deadlineAt },
    )
    const checkpoint = ProcessSupervisor.withTaskCheckpointLease(task, async () => {
      events.push("checkpoint")
    })
    await Promise.race([joined.promise, checkpoint])
    await child.settled
    // Drain the native completion callbacks while output is still held.
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(ProcessSupervisor.taskMetricsSnapshot(task).live).toBe(1)
    expect(requests).toHaveLength(2)
    expect(requests[0]!.deadline).toBe(deadlineAt)
    expect(requests[1]!.disposal).toBe(requests[0]!.disposal)
    output.resolve()
    await checkpoint
    expect(events).toEqual(["exited", "committed", "output", "checkpoint"])
    expect(ProcessSupervisor.taskMetricsSnapshot(task).live).toBe(0)
  } finally {
    output.resolve()
    await child.dispose()
    await handle.settled
  }
})

test("background stop failure retains both indexes until the same owner succeeds", async () => {
  const sessionID = Identifier.ascending("session")
  let attempts = 0
  const cause = new Error("cleanup interrupted")
  BackgroundProcessRegistry.register({
    id: "retry",
    sessionID,
    pid: 41,
    cwd: process.cwd(),
    description: "retry stop",
    command: "owned",
    async stop() {
      if (++attempts === 1) throw cause
      return 17
    },
  })
  await expect(BackgroundProcessRegistry.disposeSession(sessionID)).rejects.toMatchObject({
    errors: [{ name: "BackgroundStopError", sessionID, processID: "retry", pid: 41, cause }],
  })
  expect(BackgroundProcessRegistry.find(sessionID, "retry")?.status).toBe("running")
  expect([...BackgroundProcessRegistry.runningSessionIDs()]).toContain(sessionID)
  await BackgroundProcessRegistry.disposeSession(sessionID)
  expect(attempts).toBe(2)
})

test("a host drains its own relay during another project's stall and receives only its own outcome", async () => {
  await using a = await memoryProject("bridge-a")
  await using b = await memoryProject("bridge-b")
  const stalled = Promise.withResolvers<void>()
  const failure = new Error("host A failed")
  const first = TaskMessageProtocolBridgeTestHooks.trackLifecycle(stalled.promise, a.path)
  const delivered: string[] = []
  try {
    await TaskMessageProtocolBridgeTestHooks.enqueueRelay({
      type: "wave52",
      hostDirectory: b.path,
      fn: async () => {
        delivered.push("B")
      },
    })
    await awaitTaskMessageProtocolBridgeIdle(b.path)
  } finally {
    stalled.reject(failure)
    await expect(first).rejects.toBe(failure)
  }
  await awaitTaskMessageProtocolBridgeIdle(b.path)
  await expect(awaitTaskMessageProtocolBridgeIdle(a.path)).rejects.toBe(failure)
  await awaitTaskMessageProtocolBridgeIdle()
  expect(delivered).toEqual(["B"])
}, 60_000)

const observed = BusEvent.define("wave52.observer", z.object({ id: z.string() }))
test("an aborted publication still owns a physically active subscriber", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const end = Promise.withResolvers<void>()
      const started = Promise.withResolvers<void>()
      const owner = new AbortController()
      const stop = Bus.subscribe(observed, async () => {
        started.resolve()
        await end.promise
      })
      const publication = Bus.publish(observed, { id: "delayed" }, { signal: owner.signal })
      try {
        await started.promise
        owner.abort(new Error("subscriber cancelled"))
        await expect(publication).rejects.toBe(owner.signal.reason)
        expect(
          Bus.publicationActivitySnapshot().find((row) => row.occurrence_id === publication.occurrenceID),
        ).toMatchObject({ aborted: true, pending_local: [{ phase: "exact" }] })
      } finally {
        end.resolve()
        stop()
        await Bun.sleep(0)
      }
    },
  })
}, 60_000)

test("the gated runtime admits exact frames across every pipe split and classifies invalid frames", async () => {
  const launch = async (chunks: string[]) => {
    const handle = await defaultSpawnGatedShell({
      command: "exit 37",
      shell: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
    })
    handle.stdout?.resume()
    handle.stderr?.resume()
    for (const chunk of chunks) {
      handle.stdin!.write(chunk)
      await Bun.sleep(35)
    }
    handle.stdin!.end()
    await handle.settled
    return handle.exited
  }
  for (const frame of ["start\n", "start\r\n"]) {
    for (let i = 1; i < frame.length; i++) expect(await launch([frame.slice(0, i), frame.slice(i)])).toBe(37)
  }
  for (const invalid of ["start", "start!\n", "startxxxx\n"]) expect(await launch([invalid])).toBe(125)
}, 60_000)

test("cold Session execution composes prompt, recovery, Mission and inbox operations without preload", async () => {
  const code = [
    'const { SessionPrompt } = await import("./src/session/prompt/index.ts")',
    'const { sessionExecution, inboxExecution, missionExecution } = await import("./src/application/execution.ts")',
    "const session = sessionExecution.get()",
    "const prompt = await session.prompt()",
    "const inbox = await inboxExecution.get().runner()",
    "const mission = missionExecution.get()",
    'const proof = new Error("recovery cancelled")',
    'const outcome = await session.terminalize("cold", AbortSignal.abort(proof)).catch(error => error.message)',
    "console.log(JSON.stringify([prompt === SessionPrompt, typeof session.resumeShell, typeof inbox.wakeReleased, typeof mission.cancelChild, typeof mission.deleteSession, outcome]))",
  ].join("\n")
  const run = await NodeProcess.run({
    command: { executable: process.execPath, args: ["-e", code] },
    ownership: "owned_tree",
    cwd: path.resolve(import.meta.dir, ".."),
    timeoutMs: 45_000,
  })
  expect(JSON.parse(new TextDecoder().decode(run.stdout).trim().split("\n").at(-1)!)).toEqual([
    true,
    "function",
    "function",
    "function",
    "function",
    "recovery cancelled",
  ])
}, 60_000)

test("a terminal supervisor failure with an empty Job releases only physical ownership", async () => {
  const failure = new WindowsSupervisorFailure({
    protocol: 2,
    stage: "target_ready",
    request_id: "physical",
    runtime_occurrence_id: "owner",
    helper_pid: 10,
    target_pid: 11,
    target_process_instance_id: "target",
    active_processes: 0,
    terminal: { kind: "supervisor_failure", operation: "resume", message: "resume failed" },
  })
  const handle: ProcessSupervisor.Handle = {
    pid: 11,
    stdin: null,
    stdout: null,
    stderr: null,
    terminalFact: Promise.resolve({ exitCode: null, signal: null }),
    exited: Promise.reject(failure),
    outputSettled: Promise.resolve(),
    settled: Promise.reject(failure),
    async dispose() {},
    async terminate() {},
    unref() {},
  }
  void handle.settled.catch(() => undefined)
  await expect(ProcessSupervisor.requestDisposeAndWaitForPhysicalExit(handle, "empty Job")).resolves.toBe(failure)
  await expect(ProcessSupervisor.disposeAndWaitForExit(handle, "full")).rejects.toThrow("resume failed")
})

test.skipIf(process.platform !== "win32")(
  "a helper marker read failure after real readiness returns native zero-membership proof",
  async () => {
    const owner = currentRuntimeProcessOccurrence()
    const directory = await Global.createTemporaryDirectory("supervisor-wave52-")
    const requestID = crypto.randomUUID()
    const request = {
      kind: "command" as const,
      executable: process.execPath,
      args: ["-e", "setTimeout(() => {}, 20000)"],
      detached: false,
      request_id: requestID,
      owner_pid: owner.pid,
      owner_process_instance_id: owner.processInstanceID,
      runtime_occurrence_id: owner.occurrenceID,
      ready_file: path.join(directory, "ready.json"),
      cancel_file: path.join(directory, "cancel"),
      settled_file: path.join(directory, "settled.json"),
      launch_failed_file: path.join(directory, "launch-failed.json"),
    }
    const file = path.join(directory, "request.json")
    await writeFile(file, JSON.stringify(request))
    const helper = spawn(resolveWindowsHelper(), ["--request", file, String(PROCESS_SETTLEMENT_TIMEOUT_MS)], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    helper.stdout.resume()
    helper.stderr.resume()
    const exited = new Promise<void>((resolve, reject) => {
      helper.once("error", reject)
      helper.once("exit", () => resolve())
    })
    const observation = observeWindowsRequest({
      directory,
      requestID,
      runtimeOccurrenceID: owner.occurrenceID,
      helperPID: helper.pid,
      detached: false,
    })
    const admission = observation.admit(
      {
        exited,
        deadlineAt: Date.now() + 15000,
        stopHelper: async () => {
          helper.kill()
          await exited
        },
      },
      async (ready) => {
        await writeFile(path.join(directory, "helper.json"), JSON.stringify({ helper_pid: ready.helper_pid }))
        await readWindowsHelperMarker(directory, request)
        throw new Error("invalid marker passed validation")
      },
    )
    await expect(admission).rejects.toMatchObject({
      name: "WindowsAdmissionError",
      cause: { message: expect.stringContaining("unexpected fields") },
      cleanup: {
        kind: "settled",
        receipt: {
          stage: "target_ready",
          request_id: requestID,
          helper_pid: helper.pid,
          active_processes: 0,
          terminal: { kind: "target_exit", exit_code: 1 },
        },
      },
    })
  },
  30_000,
)
