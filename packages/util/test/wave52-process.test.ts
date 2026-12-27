import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createProcessFacade, ProcessExecutionError } from "../src/process"
import { posixMembership } from "../src/posix-process-tree"
import { observeWindowsRequest, resolveWindowsProcessSupervisor } from "../src/windows-supervisor-receipts"

test("launch ancestry retains a reparented descendant and distinguishes reused process identities", () => {
  const observe = posixMembership(800001, "owned launch")
  const root = { pid: 800001, ppid: 1, pgid: 800001, started: "first", zombie: false }
  const child = { ...root, pid: 800002, ppid: root.pid, pgid: 800002 }
  const grandchild = { ...child, pid: 800003, ppid: child.pid }
  expect(observe([grandchild, child, root])).toEqual([grandchild.pid, child.pid, root.pid])
  expect(
    observe([
      { ...grandchild, ppid: 1 },
      { ...root, zombie: true },
    ]),
  ).toEqual([grandchild.pid])
  expect(observe([{ ...grandchild, ppid: 1, started: "next" }])).toEqual([])
  expect(() => observe([{ ...root, started: "new" }])).toThrow("owned launch root process identifier was reused")
})

test("a prepared helper override determines executable identity", () => {
  const previous = process.env.OPENCORVUS_PROCESS_SUPERVISOR
  try {
    process.env.OPENCORVUS_PROCESS_SUPERVISOR = process.execPath
    expect(resolveWindowsProcessSupervisor()).toBe(process.execPath)
    process.env.OPENCORVUS_PROCESS_SUPERVISOR = path.join(os.tmpdir(), crypto.randomUUID())
    expect(() => resolveWindowsProcessSupervisor()).toThrow("Prepare opencorvus-process-supervisor.exe")
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_PROCESS_SUPERVISOR
    else process.env.OPENCORVUS_PROCESS_SUPERVISOR = previous
  }
})

test("deadline publication binds cancellation and post-ready construction failure to exact physical proof", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "wave52-owner-"))
  try {
    const observer = observeWindowsRequest({
      directory,
      requestID: "request",
      runtimeOccurrenceID: "owner",
      helperPID: 42,
      detached: true,
    })
    const identity = {
      request_id: "request",
      runtime_occurrence_id: "owner",
      helper_pid: 42,
      target_pid: 43,
      target_process_instance_id: "win32:43",
    }
    const publish = (file: string, data: unknown) => writeFile(path.join(directory, file), JSON.stringify(data))
    await publish("ready.json", { ...identity, protocol: 3, detached: true })
    const exit = Promise.withResolvers<number>()
    const cause = new Error("helper marker is malformed")
    const admission = observer.admit({ exited: exit.promise, stopHelper: async () => {} }, async () => {
      throw cause
    })
    const deadline = Date.now() + 3000
    while (true) {
      const value = await readFile(path.join(directory, "cancel"), "utf8").catch((error) => {
        if (error.code !== "ENOENT") throw error
      })
      if (value) {
        expect(Number(value)).toBeGreaterThan(deadline)
        break
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for cancellation")
      await Bun.sleep(10)
    }
    await publish("root-exit.json", { ...identity, protocol: 2, exit_code: 1 })
    await publish("settled.json", {
      ...identity,
      protocol: 2,
      stage: "target_ready",
      active_processes: 0,
      terminal: { kind: "target_exit" },
    })
    exit.resolve(1)
    await expect(admission).rejects.toMatchObject({
      name: "WindowsAdmissionError",
      cause,
      cleanup: { kind: "settled", receipt: { ...identity, active_processes: 0 } },
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("cancel serializes cleanly against concurrent physical settlement retirement", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "wave52-cancel-retire-"))
  try {
    const observer = observeWindowsRequest({
      directory,
      requestID: "req-race",
      runtimeOccurrenceID: "owner-race",
      helperPID: 77,
      detached: false,
    })
    const identity = {
      request_id: "req-race",
      runtime_occurrence_id: "owner-race",
      helper_pid: 77,
      target_pid: 78,
      target_process_instance_id: "win32:78",
    }
    const publish = (file: string, data: unknown) => writeFile(path.join(directory, file), JSON.stringify(data))
    await publish("ready.json", { ...identity, protocol: 3, detached: false })
    await publish("root-exit.json", { ...identity, protocol: 2, exit_code: 0 })
    await publish("settled.json", {
      ...identity,
      protocol: 2,
      stage: "target_ready",
      active_processes: 0,
      terminal: { kind: "target_exit" },
    })
    const cancelFirst = observer.cancel(Date.now() + 5_000)
    const proof = await observer.waitForSettlement()
    const retired = observer.retire()
    await Promise.all([cancelFirst, retired])
    await observer.cancel(Date.now() + 5_000)
    expect(proof).toMatchObject({ stage: "target_ready", terminal: { kind: "target_exit", exit_code: 0 } })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a throwing iterator return preserves the input and physical disposal errors", async () => {
  const events: string[] = []
  const cleanup = new Error("physical disposal failed")
  const receipt = { occurrenceID: "input-cleanup", pid: 12, reason: "terminated" as const, exitCode: 1, signal: null }
  const terminal = Promise.withResolvers<typeof receipt>()
  const empty = { async *[Symbol.asyncIterator]() {} }
  const facade = createProcessFacade(async () => ({
    occurrenceID: receipt.occurrenceID,
    pid: receipt.pid,
    stdin: { async write() {}, async close() {} },
    stdout: empty,
    stderr: empty,
    terminal: terminal.promise,
    outputSettled: Promise.resolve(),
    settled: terminal.promise,
    async terminate() {
      terminal.resolve(receipt)
      return receipt
    },
    async dispose() {
      events.push("dispose")
      throw cleanup
    },
    unref() {},
  }))
  const input = {
    [Symbol.asyncIterator]() {
      return {
        next: () => Promise.reject(false),
        return(): never {
          events.push("return")
          throw new Error("producer closed")
        },
      }
    },
  }
  const error: unknown = await facade.run({
    command: { executable: "input-cleanup", args: [] },
    occurrenceID: receipt.occurrenceID,
    input,
  }).catch((cause: unknown) => cause)
  if (!(error instanceof ProcessExecutionError && error.cause instanceof AggregateError)) {
    throw new Error("expected aggregate process error")
  }
  expect(error.cause.errors).toEqual([false, cleanup])
  expect(events.sort()).toEqual(["dispose", "return"])
})
