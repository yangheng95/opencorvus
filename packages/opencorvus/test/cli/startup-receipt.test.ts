import { expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import type { ArgumentsCamelCase } from "yargs"
import {
  completeBoundStartup,
  publishStartupProgressSync,
  publishStartupReceipt,
  startupFailureDiagnostics,
  type ServeOptions,
} from "../../src/cli/cmd/serve-impl"

function tempDir(prefix: string) {
  const root = process.env.OPENCORVUS_TEST_PROCESS_ROOT
  if (!root) throw new Error("Startup receipt tests require the isolated test runtime")
  return fs.mkdtempSync(path.join(root, prefix))
}

function receiptArgs(directory: string, occurrenceID: string): ArgumentsCamelCase<ServeOptions> {
  return {
    _: [],
    $0: "opencorvus",
    "startup-receipt": path.join(directory, `${occurrenceID}.startup.json`),
    "startup-occurrence": occurrenceID,
  } as unknown as ArgumentsCamelCase<ServeOptions>
}

test("startupFailureDiagnostics attaches databasePath for raw SQLITE_BUSY and preserves explicit paths", () => {
  const busy = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" })
  expect(startupFailureDiagnostics(busy, "C:/data/opencorvus.db")).toEqual({
    errorCode: "SQLITE_BUSY",
    databasePath: "C:/data/opencorvus.db",
  })

  const generic = new Error("listener bind failed")
  expect(startupFailureDiagnostics(generic, "C:/data/opencorvus.db")).toEqual({})
})

test("startup progress and terminal receipt publication survive concurrent polling reads", async () => {
  const directory = tempDir("startup-receipt-")
  const occurrenceID = "occ-concurrent-1"
  const args = receiptArgs(directory, occurrenceID)
  const target = args["startup-receipt"]!
  let polling = true
  let observed = 0
  const reader = (async () => {
    while (polling) {
      try {
        const text = fs.readFileSync(target, "utf8")
        const parsed = JSON.parse(text) as { schemaVersion: number; occurrenceID: string; outcome: string }
        expect(parsed.schemaVersion).toBe(1)
        expect(parsed.occurrenceID).toBe(occurrenceID)
        expect(["starting", "listening"]).toContain(parsed.outcome)
        observed += 1
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code !== "ENOENT" && code !== "EPERM" && code !== "EACCES" && code !== "EBUSY") {
          throw error
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
  })()

  try {
    publishStartupProgressSync(args, { stage: "opening_db" })
    publishStartupProgressSync(args, { stage: "backing_up", from: 20, to: 26 })
    for (let step = 21; step <= 26; step += 1) {
      publishStartupProgressSync(args, { stage: "migrating", from: 20, to: 26, current: step })
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    publishStartupProgressSync(args, { stage: "reconciling_schema", from: 20, to: 26 })
    publishStartupProgressSync(args, { stage: "verifying", from: 20, to: 26 })
    publishStartupProgressSync(args, { stage: "preparing_runtime" })
    await publishStartupReceipt(args, { outcome: "listening", url: "http://127.0.0.1:7878", pid: process.pid })
  } finally {
    polling = false
    await reader
  }

  expect(observed).toBeGreaterThan(0)
  expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({
    schemaVersion: 1,
    occurrenceID,
    outcome: "listening",
    url: "http://127.0.0.1:7878",
    pid: process.pid,
  })
  fs.rmSync(directory, { recursive: true, force: true })
})

test("a bound launch installs lifecycle handlers before its single terminal receipt", async () => {
  const directory = tempDir("managed-launch-")
  const args = receiptArgs(directory, "managed-ready")
  const read = () => JSON.parse(fs.readFileSync(args["startup-receipt"]!, "utf8"))
  try {
    publishStartupProgressSync(args, { stage: "preparing_runtime" })
    await completeBoundStartup(
      args,
      "http://localhost:1234",
      async () => {
        expect(read().outcome).toBe("starting")
      },
      async () => {},
    )
    await publishStartupReceipt(args, { outcome: "failed", error: "late" })
    publishStartupProgressSync(args, { stage: "opening_db" })
    expect(read()).toMatchObject({ outcome: "listening", occurrenceID: "managed-ready", pid: process.pid })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test.each(["watchdog", "receipt"])(
  "a failed %s settles the bound listener before failure publication",
  async (fault) => {
    const directory = tempDir("managed-failure-")
    const args = receiptArgs(directory, "managed-" + fault)
    const target = args["startup-receipt"]!
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("bound") })
    const events: string[] = []
    try {
      await completeBoundStartup(
        args,
        server.url.origin,
        async () => {
          events.push(await (await fetch(server.url)).text())
          if (fault === "watchdog") throw new Error("watchdog")
          fs.mkdirSync(target)
        },
        async () => {
          await server.stop(true)
          events.push("released")
          if (fault === "receipt") fs.rmdirSync(target)
        },
      ).catch(async (error) => {
        await publishStartupReceipt(args, { outcome: "failed", error: String(error) })
        events.push(JSON.parse(fs.readFileSync(target, "utf8")).outcome)
      })
      expect(events).toEqual(["bound", "released", "failed"])
    } finally {
      await server.stop(true)
      fs.rmSync(directory, { recursive: true, force: true })
    }
  },
)
