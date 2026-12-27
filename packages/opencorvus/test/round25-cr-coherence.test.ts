import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { DurablePublicationStore, setDurablePublicationTestCutHook } from "@opencorvus-ai/util/durable-publication"
import { assertWindowsRequestUnicode, spawnNodeProcess } from "@opencorvus-ai/util/process-node"
import { Global } from "../src/global"
import { PackageInstallReceipt } from "../src/bun/install-receipt"
import { isWithin } from "../src/file/paths"
import { Filesystem } from "../src/util/filesystem"
import { validateProcessPhysicalEvidence, ProcessOccurrenceEvidenceError } from "../src/runtime/process-occurrence"
import { spawnWindowsCommand, spawnWindowsShell } from "../src/shell/process-supervisor/windows-spawn"
import { parseDurableWindowsRequest, validateDetachedContext } from "../src/shell/process-supervisor/windows-transfer"

test("a reader queued behind replacement reloads one complete publication generation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "publication-generation-"))
  const store = new DurablePublicationStore(root)
  const kind = "install-cr"
  const subject = "package:test"
  const occurrenceID = "same-revision"
  const publish = async (generation: number) => {
    const common = { occurrenceID, payload: { generation }, timeCreated: generation }
    await store.create({ ...common, kind, subject })
    await store.appendPhase(kind, { ...common, sequence: 1, name: "installed" })
    await store.settle(kind, { ...common, outcome: "committed" })
  }
  try {
    await publish(1)
    const queued = Promise.withResolvers<void>()
    let reader: ReturnType<DurablePublicationStore["read"]> | undefined
    await store.withSubjectLock(kind, subject, async () => {
      setDurablePublicationTestCutHook((cut, observed) => {
        if (cut === "subject-queued" && observed === kind) queued.resolve()
      })
      reader = DurablePublicationStore.runOutsideSubjectOwners(() =>
        new DurablePublicationStore(root).read(kind, occurrenceID),
      )
      await Promise.race([queued.promise, reader])
      await store.removeSettled(kind, occurrenceID)
      await publish(2)
      expect((await store.read(kind, occurrenceID)).terminal?.payload).toEqual({ generation: 2 })
    })
    const snapshot = await reader
    expect([snapshot?.intent, snapshot?.phases[0], snapshot?.terminal].map((fact) => fact?.payload.generation)).toEqual(
      [2, 2, 2],
    )
  } finally {
    setDurablePublicationTestCutHook()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("a same-revision install supersedes the previous receipt under one subject", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "install-receipt-cr-"))
  try {
    await Global.provideRoot(home, async () => {
      const input = { root: path.join(home, "cache"), package: "local", requestedVersion: "1.0.0" }
      const store = new DurablePublicationStore(path.join(Global.Path.data, "durable-publications"))
      const id = await PackageInstallReceipt.begin(input)
      await PackageInstallReceipt.rollback(id, "first attempt")
      const first = await store.read("package-install", id)
      expect(first.terminal?.payload).toEqual({ reason: "first attempt" })
      expect(await PackageInstallReceipt.begin(input)).toBe(id)
      const open = await store.listOpen("package-install")
      expect(open.map((entry) => entry.intent.occurrenceID)).toEqual([id])
      await PackageInstallReceipt.rollback(id, "second attempt")
      expect((await store.read("package-install", id)).terminal?.payload).toEqual({ reason: "second attempt" })
    })
  } finally {
    await fs.rm(home, { recursive: true, force: true })
  }
})

test("Windows supervisor rejects malformed UTF-16 before resolution, launch and transfer", async () => {
  const bad = "bad\ud800"
  const command: { executable: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv } = {
    executable: "test.exe",
    args: ["\ud83d\udc26"],
  }
  const error = "Windows supervisor request contains an unpaired UTF-16 surrogate"
  for (const fields of [
    { executable: bad },
    { args: [bad] },
    { cwd: bad },
    { env: { [bad]: "v" } },
    { env: { key: bad } },
  ]) {
    const { executable, args, cwd, env } = { ...command, ...fields }
    await expect(spawnWindowsCommand({ executable, args, cwd, env })).rejects.toThrow(error)
    if (process.platform === "win32") {
      await expect(
        spawnNodeProcess({
          command: { executable, args },
          cwd,
          env,
          ownership: "owned_tree",
          occurrenceID: "unicode-test",
          controlSignal: new AbortController().signal,
          settlementTimeoutMs: 1000,
          settlementDeadline: () => Date.now() + 1000,
        }),
      ).rejects.toThrow(error)
    }
  }
  await expect(spawnWindowsShell({ shell: "test.exe", command: "\udc00" })).rejects.toThrow(TypeError)
  await expect(
    spawnWindowsShell({ shell: "test.exe", command: "echo" }, { executable: "bun", script: bad }),
  ).rejects.toThrow(error)
  const owner = { pid: process.pid, processInstanceID: "process", occurrenceID: "occurrence" }
  await expect(
    validateDetachedContext({ owner, requestID: "request", root: bad, diagnosticPath: "log" }),
  ).rejects.toThrow(error)
  expect(() => parseDurableWindowsRequest({ ready_file: bad }, "request")).toThrow(TypeError)
  assertWindowsRequestUnicode(command)
  expect(command.args).toEqual(["\ud83d\udc26"])
})

test("root containment and trailing separators follow the path flavor", () => {
  expect(isWithin("/", "/file")).toBe(true)
  expect(isWithin("/", "/")).toBe(true)
  expect(Filesystem.trimTrailingSeparators("/file\\/", path.posix)).toBe("/file\\")
  expect(Filesystem.trimTrailingSeparators("C:\\file\\", path.win32)).toBe("C:\\file")
  expect(Filesystem.trimTrailingSeparators("C:\\", path.win32)).toBe("C:\\")
  if (process.platform !== "win32") expect(Filesystem.normalizeForCompare("/file\\")).toBe("/file\\")
})

test("the supervisor envelope binds a positive port on the transition to running", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "launch-cr-"))
  const directory = path.join(root, "data", "process-occurrences")
  const file = path.join(directory, "launch.json")
  const identity = { process_occurrence_id: "launch", supervisor_observation_id: "observation" }
  const evidence = { kind: "managed_process_occurrence", ...identity, envelope_path: file } as const
  const observe = async (state: string, port: number | null) => {
    await fs.writeFile(
      file,
      JSON.stringify({
        ...identity,
        state,
        port,
        schema_version: 2,
        pid: process.pid,
        parent_pid: 1,
        predecessor_process_occurrence_id: null,
        predecessor_envelope_path: null,
        started_at_ms: 1,
        executable_path: "server",
        build_identity: "test",
        sidecar_log_path: "log",
        shutdown_source: null,
        shutdown_reason: null,
        exit_code: null,
        exit_signal: null,
        terminal_at_ms: null,
      }),
    )
    return Global.provideRoot(root, () => validateProcessPhysicalEvidence(evidence))
  }
  try {
    await fs.mkdir(directory, { recursive: true })
    expect(await observe("launching", null)).toEqual(evidence)
    expect(await observe("running", 65535)).toEqual(evidence)
    for (const port of [null, 0, 65536]) {
      await expect(observe("running", port)).rejects.toBeInstanceOf(ProcessOccurrenceEvidenceError)
    }
    expect(await observe("forced_exit", null)).toEqual(evidence)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
