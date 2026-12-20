import { taskProcessReadLease } from "@/shell/process-supervisor/task-leases"
import { Lock } from "@/util/lock"
import { expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Global } from "@/global"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { trackLiveHandle } from "@/shell/process-supervisor/registry"
import { childHandle } from "@/shell/process-supervisor/child-handle"
import { NodeProcess } from "@opencorvus-ai/util/process-node"

test("a failed descendant attempt retains the root receipt until successful retry and unregistration", async () => {
  const owner = "wave28-retry"
  const failure = new Error("membership uncertain")
  const attempted = Promise.withResolvers<void>()
  let attempts = 0
  const lease = await taskProcessReadLease(owner, "mandatory")
  const child = spawn(process.execPath, ["-e", "process.exit(7)"], { windowsHide: true, stdio: "ignore" })
  const handle = trackLiveHandle(
    { owner },
    childHandle(child, {
      terminateChildrenOnRootExit: true,
      tree: {
        async terminate() {
          if (++attempts === 1) {
            attempted.resolve()
            throw failure
          }
        },
        async waitForEmpty() {},
      },
    }),
  )
  lease.finishRegistration(handle)
  const checkpoint = Lock.reserveWrite("task-process:" + owner + ":mandatory")
  expect(await handle.terminalFact).toEqual({ exitCode: 7, signal: null })
  await attempted.promise
  await Bun.sleep(0)
  expect(ProcessSupervisor.metricsSnapshot().owners[owner]).toEqual({ count: 1, pids: [handle.pid] })
  expect(await ProcessSupervisor.disposeAndWaitForExit(handle, owner)).toBe(7)
  await handle.settled
  using writer = await checkpoint.acquired
  await Bun.sleep(0)
  expect({ attempts, failures: handle.cleanupFailures, live: ProcessSupervisor.metricsSnapshot().live }).toEqual({
    attempts: 2,
    failures: [failure],
    live: 0,
  })
})

test("a real application exit 125 survives both native host projections", async () => {
  const command = { executable: process.execPath, args: ["-e", "process.exit(125)"] }
  const handle = await ProcessSupervisor.spawnHostCommand({ ...command, owner: "wave28-exit" })
  await handle.settled
  expect(await handle.terminalFact).toEqual({ exitCode: 125, signal: null })
  const result = await NodeProcess.run({ command, ownership: "owned_tree", nothrow: true, timeoutMs: 10000 })
  expect(result.receipt).toMatchObject({ reason: "exited", exitCode: 125 })
}, 20000)

test.skipIf(process.platform !== "win32")(
  "deadline cancellation returns the correlated physical cleanup receipt",
  async () => {
    await expect(
      ProcessSupervisor.spawnHostCommand({
        executable: process.execPath,
        args: ["-e", "setTimeout(()=>{},3000)"],
        deadlineAt: Date.now() - 1,
      }),
    ).rejects.toMatchObject({
      name: "WindowsReadinessDeadlineError",
      code: "deadline_exceeded",
      cleanup: { kind: "settled", receipt: { active_processes: 0 } },
    })
  },
  15000,
)

test.skipIf(process.platform !== "win32")(
  "recovery admits published live requests and retains unproven detached ownership",
  async () => {
    const context = await ProcessSupervisor.createDetachedCommandContext()
    const staging = await Global.createTemporaryDirectory(".preparing-supervisor-")
    const dir = await mkdtemp(path.join(Global.Path.temporary, "supervisor-contract-"))
    const request = {
      kind: "command",
      request_id: context.requestID,
      owner_pid: 456,
      owner_process_instance_id: "old",
      runtime_occurrence_id: "old-runtime",
      detached: true,
      executable: "app",
      args: [],
      ready_file: path.join(dir, "ready.json"),
      cancel_file: path.join(dir, "cancel"),
      launch_failed_file: path.join(dir, "launch-failed.json"),
      settled_file: path.join(dir, "settled.json"),
    }
    try {
      await writeFile(path.join(staging, "preparing"), "restart")
      await writeFile(path.join(dir, "request.json"), JSON.stringify(request))
      await writeFile(
        path.join(dir, "helper.json"),
        JSON.stringify({
          protocol: 1,
          request_id: context.requestID,
          runtime_occurrence_id: "old-runtime",
          helper_pid: 457,
          helper_process_instance_id: "helper",
        }),
      )
      const live = await ProcessSupervisor.recoverOrphanedWindowsRequests({
        currentOccurrenceID: "peer",
        observeProcessOccurrence: () => "exact_live",
      })
      expect({
        inspected: live.inspected,
        live: live.retainedLive,
        preparation: await readFile(path.join(staging, "preparing"), "utf8"),
      }).toEqual({ inspected: 1, live: 1, preparation: "restart" })
      const dead = await ProcessSupervisor.recoverOrphanedWindowsRequests({
        currentOccurrenceID: "peer",
        observeProcessOccurrence: () => "dead_or_reused",
      })
      expect(dead).toMatchObject({ retainedUnknown: 1, unreconciled: [{ requestDirectory: dir }] })
      expect(JSON.parse(await readFile(path.join(dir, "request.json"), "utf8"))).toEqual(request)
      await writeFile(
        request.settled_file,
        JSON.stringify({
          protocol: 2,
          request_id: context.requestID,
          runtime_occurrence_id: "old-runtime",
          helper_pid: 457,
          target_pid: 458,
          target_process_instance_id: "win32:458",
          stage: "target_created_before_ready",
          terminal: { kind: "supervisor_failure", operation: "ready", message: "publication failed" },
          active_processes: 0,
        }),
      )
      const settled = await ProcessSupervisor.recoverOrphanedWindowsRequests({
        currentOccurrenceID: "peer",
        observeProcessOccurrence: () => "dead_or_reused",
      })
      expect(settled).toMatchObject({ inspected: 1, removed: 1 })
    } finally {
      await rm(staging, { recursive: true, force: true })
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test("root exit is observable while the tree remains owned until disposal", async () => {
  const owner = "wave28-root-first"
  const handle = await ProcessSupervisor.spawnHostCommand({
    owner,
    executable: process.execPath,
    args: [
      "-e",
      "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},15000)'],{stdio:'ignore',windowsHide:true}).unref();process.exit(17)",
    ],
    terminateChildrenOnRootExit: false,
  })
  try {
    const root = await ProcessSupervisor.awaitWithTimeout(handle.terminalFact, 5000, "Missing root receipt")
    expect(root).toEqual({ exitCode: 17, signal: null })
    expect(ProcessSupervisor.metricsSnapshot().owners[owner]).toEqual({ count: 1, pids: [handle.pid] })
  } finally {
    expect(await ProcessSupervisor.disposeAndWaitForExit(handle, owner)).toBe(17)
  }
}, 20000)
