import { expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { childHandle } from "@/shell/process-supervisor/child-handle"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Global } from "@/global"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"

for (const foreground of [true, false]) {
  test(`root exit reobserves transient membership failure autonomously (foreground=${foreground})`, async () => {
    let attempts = 0
    const observe = async () => {
      if (++attempts === 1) throw new Error("snapshot unavailable")
    }
    const handle = childHandle(
      spawn(process.execPath, ["-e", "process.exit(19)"], { stdio: "ignore", windowsHide: true }),
      { terminateChildrenOnRootExit: foreground, tree: { terminate: observe, waitForEmpty: observe } },
    )
    await handle.settled
    expect({ attempts, code: await handle.exited }).toEqual({ attempts: 2, code: 19 })
  })
}
test("exhausted membership observations report uncertainty and preserve the physical exit for retry", async () => {
  let attempts = 0
  const handle = childHandle(
    spawn(process.execPath, ["-e", "process.exit(23)"], { stdio: "ignore", windowsHide: true }),
    {
      tree: {
        async terminate() {},
        async waitForEmpty() {
          attempts++
          throw new Error("membership unavailable")
        },
      },
    },
  )
  await expect(handle.settled).rejects.toMatchObject({ name: "TreeSettlementUnresolvedError", pid: handle.pid })
  await handle.dispose()
  expect({ attempts, code: await handle.exited }).toEqual({ attempts: 3, code: 23 })
})

test.skipIf(process.platform !== "win32")(
  "recovery reports retained detached evidence and quarantined invalid requests",
  async () => {
    const context = await ProcessSupervisor.createDetachedCommandContext()
    await mkdir(Global.Path.temporary, { recursive: true })
    const dir = await mkdtemp(path.join(Global.Path.temporary, "supervisor-retain-"))
    const invalid = await mkdtemp(path.join(Global.Path.temporary, "supervisor-quarantine-"))
    // The timestamp suffix exceeds the filesystem component limit, so the
    // quarantine rename itself returns a real diagnostic.
    const tooLong = await mkdtemp(path.join(Global.Path.temporary, "supervisor-" + "x".repeat(232)))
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
      const outcome = await ProcessSupervisor.recoverOrphanedWindowsRequests({
        currentOccurrenceID: "peer",
        observeProcessOccurrence: () => "dead_or_reused",
      })
      expect(outcome).toMatchObject({ retainedUnknown: 2, quarantined: 1 })
      expect(outcome.unreconciled.map((e) => e.disposition).sort()).toEqual([
        "quarantine_failed",
        "quarantined",
        "retained",
      ])
      expect(outcome.unreconciled.find((item) => item.disposition === "quarantine_failed")).toMatchObject({
        requestDirectory: tooLong,
        quarantineFailure: expect.any(Error),
      })
      expect(JSON.parse(await readFile(path.join(dir, "request.json"), "utf8"))).toEqual(request)
    } finally {
      await rm(dir, { recursive: true, force: true })
      await rm(invalid, { recursive: true, force: true })
      await rm(tooLong, { recursive: true, force: true })
    }
  },
)

test("detached admission observes immediate exit or the native containing Job refusal", async () => {
  const context = await ProcessSupervisor.createDetachedCommandContext()
  const contained = await ProcessSupervisor.assertDetachedCommandAvailable().then(
    () => false,
    (error) => {
      if (error instanceof ProcessSupervisor.DetachedCommandAvailabilityError && error.reason === "containing_job")
        return true
      throw error
    },
  )
  const admission = ProcessSupervisor.spawnHostCommand({
    executable: process.execPath,
    args: ["-e", "process.stderr.write('detached');process.exit(17)"],
    detached: context,
  })
  try {
    if (contained) {
      await expect(admission).rejects.toMatchObject({
        receipt: { request_id: context.requestID, stage: "target_not_created", active_processes: 0 },
      })
      expect(await readFile(context.diagnosticPath, "utf8")).toContain("inherited containing Job")
      return
    }
    const handle = await admission
    try {
      await handle.settled
      expect(await handle.exited).toBe(17)
      expect(await readFile(context.diagnosticPath, "utf8")).toContain("detached")
    } finally {
      await handle.dispose()
    }
  } finally {
    await rm(context.diagnosticPath, { force: true })
  }
}, 15000)
