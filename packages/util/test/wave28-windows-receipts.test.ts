import { test, expect } from "bun:test"
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  observeWindowsRequest,
  parseWindowsReadyMarker,
  parseWindowsPreTargetSettlementMarker,
  windowsTargetExitCode,
  WindowsSupervisorFailure,
} from "../src/windows-supervisor-receipts"

const identity = { request_id: "request", helper_pid: 27, runtime_occurrence_id: "runtime" }
const target = { ...identity, target_pid: 28, target_process_instance_id: "win32:28" }
const ready = { ...target, protocol: 3, detached: false } as const
const physical = { ...target, protocol: 2, active_processes: 0 } as const
async function observe(
  run: (
    observer: ReturnType<typeof observeWindowsRequest>,
    put: (name: string, data: unknown) => Promise<void>,
    directory: string,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(path.join(tmpdir(), "wave28-receipts-"))
  try {
    const observer = observeWindowsRequest({
      directory,
      requestID: "request",
      runtimeOccurrenceID: "runtime",
      helperPID: 27,
      detached: false,
    })
    await run(observer, (name, data) => writeFile(path.join(directory, name), JSON.stringify(data)), directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test("physical pre-ready proof carries the exact failed target and operation", () =>
  observe(async (observer, put) => {
    const receipt = {
      ...physical,
      stage: "target_created_before_ready",
      terminal: { kind: "supervisor_failure", operation: "ready", message: "publication failed" },
    } as const
    await put("settled.json", receipt)
    expect(await observer.waitForSettlement()).toEqual(receipt)
    await expect(observer.admit({ exited: Promise.resolve(125), stopHelper: async () => {} })).rejects.toMatchObject({
      name: "WindowsSupervisorFailure",
      receipt,
    })
  }))

test("helper exit races a delayed marker, preserving all target exit bits", () =>
  observe(async (observer, put) => {
    await put("ready.json", ready)
    const value = await observer.admit({ exited: Promise.resolve(125), stopHelper: async () => {} })
    expect(value).toEqual(ready)
    const observed = observer.waitForSettlement()
    await Bun.sleep(25)
    await put("root-exit.json", { ...target, protocol: 2, exit_code: 0xffffffff })
    expect(await observer.rootTermination(observed)).toBe(0xffffffff)
    await put("settled.json", {
      ...physical,
      stage: "target_ready",
      terminal: { kind: "target_exit" },
    })
    expect(windowsTargetExitCode(await observed)).toBe(0xffffffff)
    await observer.retire()
  }))

test("post-ready resume failure and active-zero proof remain distinct", () =>
  observe(async (observer, put) => {
    await put("ready.json", ready)
    const receipt = {
      ...physical,
      stage: "target_ready",
      terminal: { kind: "supervisor_failure", operation: "resume", message: "ResumeThread failed" },
    } as const
    await put("settled.json", receipt)
    const proof = await observer.waitForSettlement()
    expect(proof).toEqual(receipt)
    expect(() => windowsTargetExitCode(proof)).toThrow(WindowsSupervisorFailure)
  }))

test("conflicting launch and target facts retain the original evidence", () =>
  observe(async (observer, put, directory) => {
    await put("ready.json", ready)
    await put("launch-failed.json", { ...identity, stage: "target_not_created", active_processes: 0, protocol: 1 })
    await expect(observer.waitForSettlement()).rejects.toThrow("conflicts with target process markers")
    expect(() => observer.retire()).toThrow("evidence remains unresolved")
    expect(JSON.parse(await readFile(path.join(directory, "ready.json"), "utf8"))).toEqual(ready)
  }))

for (const stage of ["target_created_before_ready", "target_ready"] as const) {
  test("suspended cancellation proves physical cleanup at " + stage, () =>
    observe(async (observer, put) => {
      if (stage === "target_ready") await put("ready.json", ready)
      const receipt = {
        ...physical,
        stage,
        terminal: { kind: "cancelled_before_execution", reason: "cancel_requested" },
      } as const
      await put("settled.json", receipt)
      const proof = await observer.waitForSettlement()
      expect(proof).toEqual(receipt)
      expect(() => windowsTargetExitCode(proof)).toThrow("Windows target cancelled before execution: cancel_requested")
    }),
  )
}

test("ready and pre-target markers enforce Windows process identity bounds", () => {
  const options = { requestID: "request", runtimeOccurrenceID: "runtime" }
  const parse = (value: unknown) => parseWindowsReadyMarker({ ...options, text: JSON.stringify(value) })
  const maximum = { ...ready, target_pid: 0xffffffff }
  expect(parse(maximum)).toEqual(maximum)
  for (const pid of [0, -1, 1.5, 0x100000000]) {
    expect(() => parse({ ...ready, target_pid: pid })).toThrow("invalid target process id")
    expect(() => parse({ ...ready, helper_pid: pid })).toThrow("invalid helper process id")
    const pre = { ...identity, helper_pid: pid, stage: "target_not_created", active_processes: 0, protocol: 1 }
    expect(() => parseWindowsPreTargetSettlementMarker({ ...options, text: JSON.stringify(pre) })).toThrow(
      "invalid helper process id",
    )
  }
  for (const id of ["", " ", " win32:28", "win32:28 ", "win32:028", "target"]) {
    expect(() => parse({ ...ready, target_process_instance_id: id })).toThrow("invalid target process instance identity")
  }
})

test("root exit and physical settlement validate identity before correlating receipts", () =>
  observe(async (observer, put) => {
    await put("ready.json", ready)
    const settled = { ...physical, stage: "target_ready", terminal: { kind: "target_exit" } }
    await put("settled.json", { ...settled, helper_pid: 0x100000000 })
    await expect(observer.readSettlement()).rejects.toMatchObject({ name: "ZodError" })
    await put("settled.json", settled)
    await put("root-exit.json", { ...target, protocol: 2, exit_code: 0, target_process_instance_id: "win32:28 " })
    await expect(observer.readSettlement()).rejects.toMatchObject({ name: "ZodError" })
    await put("root-exit.json", { ...target, protocol: 2, exit_code: 0 })
    expect(windowsTargetExitCode(await observer.waitForSettlement())).toBe(0)
  }))
