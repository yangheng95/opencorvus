import { createOpenCorvus } from "../src/index.js"
import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { combineServerStartupFailures, createOpenCorvusServer } from "../src/server.js"
import { BoundedDiagnosticTail, SERVER_STARTUP_DIAGNOSTIC_LIMIT_BYTES } from "../src/server-diagnostic-tail.js"

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ESRCH") return false
    if (code === "EPERM") return true
    throw error
  }
}

async function waitForFileText(file: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const raw = readFileSync(file, "utf8")
      if (raw.length > 0) return raw
    }
    await delay(10)
  }
  throw new Error(`Timed out waiting for file: ${file}`)
}

async function waitForPidFile(file: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const raw = readFileSync(file, "utf8").trim()
      const pid = Number(raw)
      if (raw && Number.isSafeInteger(pid) && pid > 0) return pid
    }
    await delay(10)
  }
  throw new Error(`Timed out waiting for pid file: ${file}`)
}

async function expectRejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
  throw new Error("Expected promise to reject")
}

async function waitForPidExit(pid: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true
    await delay(20)
  }
  return !isPidAlive(pid)
}

async function killIfAlive(pid: number | undefined) {
  if (pid === undefined || !isPidAlive(pid)) return
  process.kill(pid, "SIGKILL")
  await waitForPidExit(pid, 2_000)
}

async function removeTempDir(dir: string) {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EBUSY" && code !== "ENOTEMPTY") throw error
      await delay(50)
    }
  }
  rmSync(dir, { recursive: true, force: true })
}

describe("createOpenCorvusServer", () => {
  test("preserves one ordered primary and cleanup failure contract", () => {
    const primary = new Error("startup failed")
    const cleanup = new Error("dispose failed")
    const combined = combineServerStartupFailures(primary, [new AggregateError([cleanup, cleanup], "cleanup")])

    expect(combined).toBeInstanceOf(AggregateError)
    expect((combined as AggregateError).errors).toEqual([primary, cleanup])
  })

  test.serial("terminates the spawned process when startup times out", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-"))
    const pidFile = path.join(tempDir, "fake-server.pid")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousPidFile = process.env.OPENCORVUS_FAKE_PID_FILE
    let pid: number | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const fs = require("node:fs")',
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_PID_FILE, String(process.pid))",
        'process.stderr.write("startup-stage=waiting-for-runtime")',
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_PID_FILE = pidFile

    try {
      const startup = createOpenCorvusServer({ timeout: 3_000, port: 0 })
      void startup.catch(() => undefined)
      pid = await waitForPidFile(pidFile, 4_000)

      const failure = await expectRejection(startup)
      expect(failure.message).toContain("Timeout waiting for server to start after 3000ms")
      expect(failure.message).toContain("Server output: startup-stage=waiting-for-runtime")
      expect(await waitForPidExit(pid, 2_000)).toBe(true)
    } finally {
      await killIfAlive(pid)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousPidFile === undefined) delete process.env.OPENCORVUS_FAKE_PID_FILE
      else process.env.OPENCORVUS_FAKE_PID_FILE = previousPidFile
      await removeTempDir(tempDir)
    }
  }, 12000)

  test.serial("rejects a listening receipt that names a different spawned process", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-receipt-pid-"))
    const pidFile = path.join(tempDir, "fake-server.pid")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousPidFile = process.env.OPENCORVUS_FAKE_PID_FILE
    let pid: number | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const fs = require("node:fs")',
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_PID_FILE, String(process.pid))",
        'const receiptArg = process.argv.find((value) => value.startsWith("--startup-receipt="))',
        'const occurrenceArg = process.argv.find((value) => value.startsWith("--startup-occurrence="))',
        'const target = receiptArg.slice("--startup-receipt=".length)',
        'const occurrenceID = occurrenceArg.slice("--startup-occurrence=".length)',
        'fs.writeFileSync(target + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID, outcome: "listening", url: "http://127.0.0.1:43212", pid: process.pid + 1 }))',
        'fs.renameSync(target + ".tmp", target)',
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_PID_FILE = pidFile
    try {
      const startup = createOpenCorvusServer({ timeout: 2_000, port: 0 })
      void startup.catch(() => undefined)
      pid = await waitForPidFile(pidFile, 2_000)
      const failure = await expectRejection(startup)
      expect(failure.message).toContain("does not match spawned process")
      expect(await waitForPidExit(pid, 2_000)).toBe(true)
    } finally {
      await killIfAlive(pid)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousPidFile === undefined) delete process.env.OPENCORVUS_FAKE_PID_FILE
      else process.env.OPENCORVUS_FAKE_PID_FILE = previousPidFile
      await removeTempDir(tempDir)
    }
  })

  test.serial("terminates ignored-stdio descendants when startup times out", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-descendant-timeout-"))
    const rootPidFile = path.join(tempDir, "fake-server.pid")
    const childPidFile = path.join(tempDir, "fake-child.pid")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousRootPidFile = process.env.OPENCORVUS_FAKE_PID_FILE
    const previousChildPidFile = process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
    let rootPid: number | undefined
    let childPid: number | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const { spawn } = require("node:child_process")',
        'const fs = require("node:fs")',
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_PID_FILE, String(process.pid))",
        `const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })`,
        "child.unref()",
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_CHILD_PID_FILE, String(child.pid))",
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_PID_FILE = rootPidFile
    process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = childPidFile

    try {
      const startup = createOpenCorvusServer({ timeout: 3_000, port: 0 })
      void startup.catch(() => undefined)
      rootPid = await waitForPidFile(rootPidFile, 4_000)
      childPid = await waitForPidFile(childPidFile, 4_000)
      const failure = await expectRejection(startup)
      expect(failure.message).toContain("Timeout waiting for server to start after 3000ms")
      expect(await waitForPidExit(rootPid, 4_000)).toBe(true)
      expect(await waitForPidExit(childPid, 4_000)).toBe(true)
    } finally {
      await killIfAlive(childPid)
      await killIfAlive(rootPid)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousRootPidFile === undefined) delete process.env.OPENCORVUS_FAKE_PID_FILE
      else process.env.OPENCORVUS_FAKE_PID_FILE = previousRootPidFile
      if (previousChildPidFile === undefined) delete process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
      else process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = previousChildPidFile
      await removeTempDir(tempDir)
    }
  }, 12000)

  test.serial("terminates ignored-stdio descendants when server exits before startup", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-descendant-exit-"))
    const childPidFile = path.join(tempDir, "fake-child.pid")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousChildPidFile = process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
    let childPid: number | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const { spawn } = require("node:child_process")',
        'const fs = require("node:fs")',
        `const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })`,
        "child.unref()",
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_CHILD_PID_FILE, String(child.pid))",
        "process.exit(7)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = childPidFile

    try {
      const startup = createOpenCorvusServer({ timeout: 2_000, port: 0 })
      void startup.catch(() => undefined)
      childPid = await waitForPidFile(childPidFile, 2_000)

      const failure = await expectRejection(startup)
      expect(failure.message).toContain("Server exited with code 7")
      expect(await waitForPidExit(childPid, 4_000)).toBe(true)
    } finally {
      await killIfAlive(childPid)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousChildPidFile === undefined) delete process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
      else process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = previousChildPidFile
      await removeTempDir(tempDir)
    }
  })

  test.serial("close terminates ignored-stdio descendants", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-descendant-close-"))
    const childPidFile = path.join(tempDir, "fake-child.pid")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousChildPidFile = process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
    let childPid: number | undefined
    let server: Awaited<ReturnType<typeof createOpenCorvusServer>> | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const { spawn } = require("node:child_process")',
        'const fs = require("node:fs")',
        `const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })`,
        "child.unref()",
        "fs.writeFileSync(process.env.OPENCORVUS_FAKE_CHILD_PID_FILE, String(child.pid))",
        'const receiptArg = process.argv.find((value) => value.startsWith("--startup-receipt="))',
        'const occurrenceArg = process.argv.find((value) => value.startsWith("--startup-occurrence="))',
        "if (receiptArg && occurrenceArg) {",
        '  const target = receiptArg.slice("--startup-receipt=".length)',
        '  const occurrenceID = occurrenceArg.slice("--startup-occurrence=".length)',
        '  fs.writeFileSync(target + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID, outcome: "listening", url: "http://127.0.0.1:43210", pid: process.pid }))',
        '  fs.renameSync(target + ".tmp", target)',
        "}",
        'console.log("server listening on http://127.0.0.1:43210")',
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = childPidFile

    try {
      server = await createOpenCorvusServer({ timeout: 2_000, port: 0 })
      childPid = await waitForPidFile(childPidFile, 2_000)

      await server.close()
      server = undefined
      expect(await waitForPidExit(childPid, 4_000)).toBe(true)
    } finally {
      await server?.close().catch(() => undefined)
      await killIfAlive(childPid)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousChildPidFile === undefined) delete process.env.OPENCORVUS_FAKE_CHILD_PID_FILE
      else process.env.OPENCORVUS_FAKE_CHILD_PID_FILE = previousChildPidFile
      await removeTempDir(tempDir)
    }
  })

  test.serial("keeps a ready server alive after startup controls are released, then closes it", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-ready-lifetime-"))
    const lifecycleFile = path.join(tempDir, "lifecycle.txt")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousLifecycleFile = process.env.OPENCORVUS_FAKE_LIFECYCLE_FILE
    const controller = new AbortController()
    let server: Awaited<ReturnType<typeof createOpenCorvusServer>> | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const fs = require("node:fs")',
        'const receiptArg = process.argv.find((value) => value.startsWith("--startup-receipt="))',
        'const occurrenceArg = process.argv.find((value) => value.startsWith("--startup-occurrence="))',
        'const target = receiptArg.slice("--startup-receipt=".length)',
        'const occurrenceID = occurrenceArg.slice("--startup-occurrence=".length)',
        'fs.writeFileSync(target + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID, outcome: "listening", url: "http://127.0.0.1:43211", pid: process.pid }))',
        'fs.renameSync(target + ".tmp", target)',
        'setTimeout(() => fs.writeFileSync(process.env.OPENCORVUS_FAKE_LIFECYCLE_FILE, "alive-after-startup-controls-released"), 1300)',
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_LIFECYCLE_FILE = lifecycleFile
    try {
      server = await createOpenCorvusServer({ timeout: 1_000, port: 0, signal: controller.signal })
      controller.abort()
      await waitForFileText(lifecycleFile, 2_000)
      expect(readFileSync(lifecycleFile, "utf8")).toBe("alive-after-startup-controls-released")
      await server.close()
      server = undefined
    } finally {
      await server?.close().catch(() => undefined)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousLifecycleFile === undefined) delete process.env.OPENCORVUS_FAKE_LIFECYCLE_FILE
      else process.env.OPENCORVUS_FAKE_LIFECYCLE_FILE = previousLifecycleFile
      await removeTempDir(tempDir)
    }
  })

  test("retains an exact UTF-8 byte-bounded diagnostic tail", () => {
    const tail = new BoundedDiagnosticTail(12)
    const encoded = Buffer.from("prefix-甲乙终点", "utf8")
    tail.append(encoded.subarray(0, encoded.length - 2))
    tail.append(encoded.subarray(encoded.length - 2))

    expect(tail.snapshot()).toEqual({
      text: "甲乙终点",
      truncated: true,
      retainedBytes: 12,
    })
  })

  test("preserves non-truncated flag on exact-limit append and trims mid-character multi-byte UTF-8 boundaries cleanly", () => {
    const exact = new BoundedDiagnosticTail(4)
    exact.append("abcd")
    expect(exact.snapshot()).toEqual({
      text: "abcd",
      truncated: false,
      retainedBytes: 4,
    })
    exact.append("e")
    expect(exact.snapshot()).toEqual({
      text: "bcde",
      truncated: true,
      retainedBytes: 4,
    })

    const midThreeByte = new BoundedDiagnosticTail(4)
    midThreeByte.append("a中cd")
    expect(midThreeByte.snapshot()).toEqual({
      text: "cd",
      truncated: true,
      retainedBytes: 2,
    })

    const midFourByte = new BoundedDiagnosticTail(3)
    midFourByte.append("x😀y")
    expect(midFourByte.snapshot()).toEqual({
      text: "y",
      truncated: true,
      retainedBytes: 1,
    })

    const exactFourByte = new BoundedDiagnosticTail(4)
    exactFourByte.append("x😀")
    expect(exactFourByte.snapshot()).toEqual({
      text: "😀",
      truncated: true,
      retainedBytes: 4,
    })

    const invalidExpanded = new BoundedDiagnosticTail(2)
    invalidExpanded.append(Buffer.from([0xff, 0x61]))
    expect(invalidExpanded.snapshot()).toEqual({
      text: "a",
      truncated: false,
      retainedBytes: 1,
    })
  })

  test.serial("drains stdout and stderr after the startup receipt settles, until close", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-drain-"))
    const completionFile = path.join(tempDir, "drain-complete")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    const previousCompletionFile = process.env.OPENCORVUS_FAKE_COMPLETION_FILE
    let server: Awaited<ReturnType<typeof createOpenCorvusServer>> | undefined

    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const fs = require("node:fs")',
        'const receiptArg = process.argv.find((value) => value.startsWith("--startup-receipt="))',
        'const occurrenceArg = process.argv.find((value) => value.startsWith("--startup-occurrence="))',
        "if (receiptArg && occurrenceArg) {",
        '  const target = receiptArg.slice("--startup-receipt=".length)',
        '  const occurrenceID = occurrenceArg.slice("--startup-occurrence=".length)',
        '  fs.writeFileSync(target + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID, outcome: "listening", url: "http://127.0.0.1:43210", pid: process.pid }))',
        '  fs.renameSync(target + ".tmp", target)',
        "}",
        'process.stdout.write("opencorvus server listening")',
        "setTimeout(() => {",
        '  const flood = Buffer.alloc(2 * 1024 * 1024, "x")',
        "  process.stdout.write(flood, () => {",
        "    process.stderr.write(flood, () => {",
        '      fs.writeFileSync(process.env.OPENCORVUS_FAKE_COMPLETION_FILE, "drained")',
        "    })",
        "  })",
        "}, 10)",
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )

    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    process.env.OPENCORVUS_FAKE_COMPLETION_FILE = completionFile
    try {
      server = await createOpenCorvusServer({ timeout: 2_000, port: 0 })
      // The receipt is the readiness fact; console output decides nothing.
      expect(server.url).toBe("http://127.0.0.1:43210")
      await waitForFileText(completionFile, 4_000)
      expect(readFileSync(completionFile, "utf8")).toBe("drained")
      await server.close()
      server = undefined
    } finally {
      await server?.close().catch(() => undefined)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      if (previousCompletionFile === undefined) delete process.env.OPENCORVUS_FAKE_COMPLETION_FILE
      else process.env.OPENCORVUS_FAKE_COMPLETION_FILE = previousCompletionFile
      await removeTempDir(tempDir)
    }
  })

  test.serial("returns only the bounded diagnostic tail when startup exits", async () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-tail-"))
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const flood = Buffer.alloc(2 * 1024 * 1024, "z")',
        'process.stderr.write(flood, () => process.stderr.write("甲乙终点", () => process.exit(7)))',
        "",
      ].join("\n"),
    )
    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    try {
      let failure: Error | undefined
      try {
        await createOpenCorvusServer({ timeout: 2_000, port: 0 })
      } catch (error) {
        failure = error as Error
      }
      if (!failure) throw new Error("Expected bounded startup diagnostic failure")
      expect(failure.message).toContain("Server exited with code 7")
      expect(failure.message).toContain("truncated=true")
      const diagnostic = failure.message.split(": ").at(-1) ?? ""
      expect(Buffer.byteLength(diagnostic, "utf8")).toBeLessThanOrEqual(SERVER_STARTUP_DIAGNOSTIC_LIMIT_BYTES)
      expect(diagnostic.endsWith("甲乙终点")).toBe(true)
    } finally {
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      await removeTempDir(tempDir)
    }
  })

  test.serial("rejects invalid launcher options with RangeError and preserves defaults for explicit undefined fields", async () => {
    const invalidCases = [
      { hostname: "   " },
      { port: -1 },
      { port: 65536 },
      { port: Number.NaN },
      { port: 1.5 },
      { timeout: 0 },
      { timeout: -10 },
      { timeout: Number.NaN },
      { timeout: Number.POSITIVE_INFINITY },
    ]
    const rejected: string[] = []
    for (const options of invalidCases) {
      const outcome = await createOpenCorvusServer(options).then(
        async (server) => {
          await server.close()
          return "resolved"
        },
        (error) => (error instanceof RangeError ? "RangeError" : String(error)),
      )
      rejected.push(outcome)
    }
    expect(rejected).toEqual(Array.from({ length: invalidCases.length }, () => "RangeError"))

    const tempDir = mkdtempSync(path.join(tmpdir(), "opencorvus-sdk-server-defaults-"))
    const argsFile = path.join(tempDir, "argv.json")
    const previousCwd = process.cwd()
    const previousBinPath = process.env.OPENCORVUS_BIN_PATH
    let server: Awaited<ReturnType<typeof createOpenCorvusServer>> | undefined
    writeFileSync(
      path.join(tempDir, "serve"),
      [
        'const fs = require("node:fs")',
        `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))`,
        'const receiptArg = process.argv.find((value) => value.startsWith("--startup-receipt="))',
        'const occurrenceArg = process.argv.find((value) => value.startsWith("--startup-occurrence="))',
        "if (receiptArg && occurrenceArg) {",
        '  const target = receiptArg.slice("--startup-receipt=".length)',
        '  const occurrenceID = occurrenceArg.slice("--startup-occurrence=".length)',
        '  fs.writeFileSync(target + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID, outcome: "listening", url: "http://127.0.0.1:43211", pid: process.pid }))',
        '  fs.renameSync(target + ".tmp", target)',
        "}",
        "setInterval(() => {}, 10_000)",
        "",
      ].join("\n"),
    )
    process.chdir(tempDir)
    process.env.OPENCORVUS_BIN_PATH = "node"
    try {
      server = await createOpenCorvusServer({ hostname: undefined, port: undefined, timeout: undefined })
      expect(server.url).toBe("http://127.0.0.1:43211")
      const spawnedArgs = JSON.parse(readFileSync(argsFile, "utf8")) as string[]
      expect(spawnedArgs).toContain("--hostname=127.0.0.1")
      expect(spawnedArgs).toContain("--port=7878")
      await server.close()
      for (const [port, expected] of [[undefined, 4567], [0, 0]] as const) {
        server = await createOpenCorvusServer({ port, config: { server: { port: 4567 } } })
        expect(JSON.parse(readFileSync(argsFile, "utf8"))).toContain("--port=" + expected)
        await server.close()
      }
      server = undefined
    } finally {
      await server?.close().catch(() => undefined)
      process.chdir(previousCwd)
      if (previousBinPath === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = previousBinPath
      await removeTempDir(tempDir)
    }
  })
})

test.serial(
  "convenience initialization reclaims each admitted server on client and Git errors",
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), "sdk-initialization-"))
    const cwd = process.cwd()
    const binary = process.env.OPENCORVUS_BIN_PATH
    const pidFile = path.join(root, "admitted.pid")
    writeFileSync(
      path.join(root, "serve"),
      `
    const fs=require("node:fs")
    const option=name=>process.argv.find(x=>x.startsWith("--"+name+"=")).split("=").slice(1).join("=")
    const receipt=option("startup-receipt")
    fs.writeFileSync("admitted.pid",String(process.pid))
    fs.writeFileSync(receipt+".tmp",JSON.stringify({schemaVersion:1,occurrenceID:option("startup-occurrence"),outcome:"listening",url:"http://127.0.0.1:43211",pid:process.pid}))
    fs.renameSync(receipt+".tmp",receipt)
    setInterval(()=>{},10000)
  `,
    )
    try {
      process.chdir(root)
      process.env.OPENCORVUS_BIN_PATH = "node"
      for (const initGit of [false, true]) {
        const failed = await expectRejection(
          createOpenCorvus({
            timeout: 10000,
            port: 0,
            directory: root,
            initGit,
            ...(initGit
              ? { fetch: Object.assign(async () => Response.json({ error: "rejected" }, { status: 409 }), { preconnect: fetch.preconnect }) }
              : { password: "test", headers: { "invalid header": "invalid" } }),
          }),
        )
        const pid = await waitForPidFile(pidFile, 2000)
        try {
          expect(await waitForPidExit(pid, 2000)).toBe(true)
          if (initGit) expect(failed.message).toContain("createOpenCorvus initGit failed")
          else expect(failed).toBeInstanceOf(TypeError)
        } finally {
          await killIfAlive(pid)
        }
      }
    } finally {
      process.chdir(cwd)
      if (binary === undefined) delete process.env.OPENCORVUS_BIN_PATH
      else process.env.OPENCORVUS_BIN_PATH = binary
      await removeTempDir(root)
    }
  },
  30000,
)

test("physical output streams independently complete split characters in arrival order", () => {
  const tail = new BoundedDiagnosticTail(8)
  const stdout = tail.stream()
  const stderr = tail.stream()
  const word = Buffer.from("中")
  const symbol = Buffer.from("🌊")
  stdout(word.subarray(0, 1))
  stderr(Buffer.from("prefixX"))
  stderr(symbol.subarray(0, 2))
  stdout(word.subarray(1))
  stderr(symbol.subarray(2))
  stdout()
  stderr()
  expect(tail.snapshot()).toEqual({ text: "X中🌊", truncated: true, retainedBytes: 8 })
})

test.serial(
  "owned client and spawned server use the same explicit credentials",
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), "sdk-auth-"))
    const cwd = process.cwd()
    const keys = ["OPENCORVUS_BIN_PATH", "OPENCORVUS_SERVER_USERNAME", "OPENCORVUS_SERVER_PASSWORD"]
    const previous = keys.map((key) => process.env[key])
    writeFileSync(
      path.join(root, "serve"),
      `
    const fs = require("node:fs")
    const option = name => process.argv.find(x => x.startsWith("--" + name + "=")).split("=").slice(1).join("=")
    const auth = "Basic " + Buffer.from(process.env.OPENCORVUS_SERVER_USERNAME + ":" + process.env.OPENCORVUS_SERVER_PASSWORD).toString("base64")
    const server = require("node:http").createServer((req, res) => {
      res.writeHead(req.headers.authorization === auth ? 200 : 401, { "content-type": "application/json" })
      res.end("[]")
    }).listen(0, "127.0.0.1", () => {
      const file = option("startup-receipt")
      fs.writeFileSync(file + ".tmp", JSON.stringify({ schemaVersion: 1, occurrenceID: option("startup-occurrence"),
        outcome: "listening", url: "http://127.0.0.1:" + server.address().port, pid: process.pid }))
      fs.renameSync(file + ".tmp", file)
    })
  `,
    )
    try {
      process.chdir(root)
      process.env.OPENCORVUS_BIN_PATH = "node"
      process.env.OPENCORVUS_SERVER_USERNAME = "ambient"
      process.env.OPENCORVUS_SERVER_PASSWORD = "ambient"
      const { client, server } = await createOpenCorvus({
        username: "owned",
        password: "selected",
        headers: { authorization: "Basic " + btoa("ambient:ambient") },
        port: 0,
        timeout: 10000,
      })
      try {
        expect((await client.channel.list(undefined, { throwOnError: true })).response.status).toBe(200)
        for (const [identity, status] of [
          ["owned:selected", 200],
          ["ambient:ambient", 401],
        ] as const) {
          const response = await fetch(server.url + "/channel", {
            headers: { Authorization: "Basic " + btoa(identity) },
          })
          expect(response.status).toBe(status)
          await response.text()
        }
      } finally {
        await server.close()
      }
    } finally {
      process.chdir(cwd)
      keys.forEach((key, i) => {
        if (previous[i] === undefined) delete process.env[key]
        else process.env[key] = previous[i]
      })
      await removeTempDir(root)
    }
  },
  20000,
)
