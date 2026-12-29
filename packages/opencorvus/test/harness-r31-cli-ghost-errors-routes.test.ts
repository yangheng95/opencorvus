import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { CliInputError, FormatError, formatCliFailure } from "@/cli/error"
import {
  ImportFileInvalidSnapshotError,
  ImportProjectDirectoryMismatchError,
  importSessionFromFile,
} from "@/cli/cmd/import"
import { Instance } from "@/project/instance"
import { registeredDirectories } from "@/project/project-registry"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PKG_DIR = path.resolve(import.meta.dir, "..")

function runCliSubprocess(args: string[], options: { home: string; cwd?: string }) {
  const base = currentTestChildEnvironment()
  const proc = Bun.spawnSync([process.execPath, "--no-env-file", "src/index.ts", ...args], {
    cwd: options.cwd ?? PKG_DIR,
    env: {
      ...base,
      OPENCORVUS_HOME: options.home,
      OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "true",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  })
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("R31 harness positive contract tests", () => {
  test("R31-01: importSessionFromFile rejects missing files and mismatched project directories before registering a project", async () => {
    await using sourceProject = await memoryProject("r31-import-source")
    await using unregisteredTarget = await memoryDirectory("r31-import-unregistered")

    const snapshotPath = path.join(sourceProject.path, "snapshot.json")
    const exportedSnapshot = await Instance.provide({
      directory: sourceProject.path,
      fn: async () => {
        const created = await Session.create({ kind: "root", title: "R31 Snapshot Source" })
        const snapshot = {
          schemaVersion: 1 as const,
          info: created,
          messages: [],
        }
        await fs.writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), "utf8")
        return snapshot
      },
    })

    const beforeDirs = registeredDirectories()
    expect(beforeDirs).toEqual([sourceProject.path])

    await expect(
      importSessionFromFile(path.join(unregisteredTarget.path, "missing.json"), unregisteredTarget.path),
    ).rejects.toThrow("Import file not found")
    expect(registeredDirectories()).toEqual(beforeDirs)

    await expect(importSessionFromFile(snapshotPath, unregisteredTarget.path)).rejects.toThrow(
      `Session snapshot ${exportedSnapshot.info.id} belongs to project directory`,
    )
    expect(registeredDirectories()).toEqual(beforeDirs)
  })

  test("R31-01: existing-session CLI mutations and read-only debug commands preserve the registered project list", async () => {
    await using home = await memoryDirectory("r31-cli-home")
    await using freshDir = await memoryDirectory("r31-cli-fresh")

    const commands: { args: string[]; cwd?: string; expectedCode: number }[] = [
      { args: ["import", path.join(freshDir.path, "missing.json"), "--dir", freshDir.path], expectedCode: 1 },
      { args: ["session", "fork", "ses_00000000000000000000000000", "--dir", freshDir.path], expectedCode: 1 },
      { args: ["session", "delete", "ses_00000000000000000000000000", "--dir", freshDir.path], expectedCode: 1 },
      {
        args: ["session", "submit", "ses_00000000000000000000000000", "--op", "{invalid-json", "--dir", freshDir.path],
        expectedCode: 1,
      },
      { args: ["debug", "config"], cwd: freshDir.path, expectedCode: 0 },
      { args: ["debug", "gc"], cwd: freshDir.path, expectedCode: 0 },
    ]

    for (const entry of commands) {
      if (entry.cwd) {
        const debugProc = Bun.spawnSync(
          [process.execPath, "--no-env-file", path.join(PKG_DIR, "src/index.ts"), ...entry.args],
          {
            cwd: entry.cwd,
            env: {
              ...currentTestChildEnvironment(),
              OPENCORVUS_HOME: home.path,
              OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "true",
              LANG: "en_US.UTF-8",
              LC_ALL: "en_US.UTF-8",
            },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            timeout: 30_000,
          },
        )
        expect(debugProc.exitCode, entry.args.join(" ") + " stderr=" + debugProc.stderr.toString()).toBe(
          entry.expectedCode,
        )
      } else {
        const result = runCliSubprocess([...entry.args], { home: home.path })
        expect(result.exitCode, entry.args.join(" ") + " stderr=" + result.stderr).toBe(entry.expectedCode)
      }
    }

    const scrap = runCliSubprocess(["debug", "scrap"], { home: home.path })
    expect(scrap.exitCode, scrap.stderr).toBe(0)
    expect(JSON.parse(scrap.stdout)).toEqual([])
  }, 60_000)

  test("R31-02: FormatError and CLI subprocesses present actionable diagnostics directly without Unexpected error wrapper", async () => {
    const cliErr = new CliInputError({ message: "Provider ID must not be empty" })
    expect(FormatError(cliErr)).toBe("Provider ID must not be empty")
    expect(formatCliFailure(cliErr, "/tmp/r31.log")).toBe("Provider ID must not be empty")

    const readonlySqliteErr = Object.assign(new Error("attempt to write a readonly database"), {
      code: "SQLITE_READONLY",
    })
    const formattedReadonly = formatCliFailure(readonlySqliteErr, "/tmp/r31.log")
    expect(formattedReadonly.startsWith("attempt to write a readonly database (SQLITE_READONLY)")).toBe(true)
    expect(formattedReadonly).toContain("opencorvus db <query>")

    const invalidSnap = new ImportFileInvalidSnapshotError({ file: "a.json", message: "Invalid snapshot payload" })
    expect(FormatError(invalidSnap)).toBe("Invalid snapshot payload")
    const mismatch = new ImportProjectDirectoryMismatchError({
      file: "a.json",
      sessionID: "ses_1",
      snapshotDirectory: "/a",
      targetDirectory: "/b",
      message: "Project directory mismatch",
    })
    expect(FormatError(mismatch)).toBe("Project directory mismatch")

    await using home = await memoryDirectory("r31-cli-err-home")
    // Ensure database exists first via db repair
    const initDb = runCliSubprocess(["db", "repair"], { home: home.path })
    expect(initDb.exitCode, initDb.stderr).toBe(0)

    const cases: { args: string[]; expectedPrefix: string }[] = [
      {
        args: ["db", "DELETE FROM project"],
        expectedPrefix: "Error: attempt to write a readonly database (SQLITE_READONLY)",
      },
      {
        args: ["db", "SELECT * FROM no_such_table_r31"],
        expectedPrefix: "Error: no such table: no_such_table_r31 (SQLITE_ERROR)",
      },
      {
        args: ["db", "unknownsub"],
        expectedPrefix: 'Error: Unknown db subcommand "unknownsub".',
      },
      {
        args: ["auth", "export", "   "],
        expectedPrefix: "Error: Provider ID must not be empty or whitespace-only when explicitly specified",
      },
      {
        args: ["session", "fork", "not-a-canonical-session"],
        expectedPrefix: "Error: Invalid sessionID:",
      },
      {
        args: ["session", "submit", "ses_00000000000000000000000000", "--op", "{bad"],
        expectedPrefix: "Error: Invalid --op JSON:",
      },
    ]

    for (const item of cases) {
      const res = runCliSubprocess(item.args, { home: home.path })
      expect(res.exitCode, `${item.args.join(" ")} stdout=${res.stdout} stderr=${res.stderr}`).toBe(1)
      const firstLine = res.stderr.trim().split(/\r?\n/)[0] ?? ""
      expect(firstLine.startsWith(item.expectedPrefix), `${item.args.join(" ")} got: ${res.stderr}`).toBe(true)
    }
  }, 60_000)

  test("R31-03: tightened clean HTTP routes reject unknown query keys with HTTP 400", async () => {
    await using project = await memoryProject("r31-strict-routes")
    const app = Server.App()
    const dir = encodeURIComponent(project.path)

    const cases: { method: string; path: string; body?: Record<string, unknown> }[] = [
      {
        method: "GET",
        path: `/expert-squad/configuration?directory=${dir}&id=base&installationScope=project&__r31_bogus=1`,
      },
      {
        method: "PUT",
        path: `/expert-squad/configuration?directory=${dir}&__r31_bogus=1`,
        body: { id: "base", installationScope: "project", updates: {} },
      },
      {
        method: "GET",
        path: `/expert-squad/multica/squads?directory=${dir}&__r31_bogus=1`,
      },
      {
        method: "POST",
        path: `/expert-squad/multica/preview?directory=${dir}&__r31_bogus=1`,
        body: { squadID: "sq_1" },
      },
      {
        method: "POST",
        path: `/expert-squad/repair-bundled?directory=${dir}&__r31_bogus=1`,
      },
      {
        method: "POST",
        path: `/expert-squad/update?directory=${dir}&__r31_bogus=1`,
        body: { id: "base", installationScope: "project", source: "bundled" },
      },
      {
        method: "POST",
        path: `/expert-squad/uninstall?directory=${dir}&__r31_bogus=1`,
        body: { id: "base", installationScope: "project", replacementID: "base" },
      },
      {
        method: "POST",
        path: `/skill/market/install?directory=${dir}&__r31_bogus=1`,
        body: { slug: "test", expectedDigest: "sha256:0000" },
      },
      {
        method: "POST",
        path: `/skill/update?directory=${dir}&__r31_bogus=1`,
        body: { name: "archify" },
      },
      {
        method: "GET",
        path: `/session/ses_00000000000000000000000000/trace?directory=${dir}&__r31_bogus=1`,
      },
      {
        method: "POST",
        path: `/interaction/int_00000000000000000000000000/reply?directory=${dir}&__r31_bogus=1`,
        body: { message: "ok" },
      },
      {
        method: "POST",
        path: `/interaction/int_00000000000000000000000000/reject?directory=${dir}&__r31_bogus=1`,
        body: { message: "no" },
      },
      {
        method: "PATCH",
        path: `/goal/goal_1?directory=${dir}&__r31_bogus=1`,
        body: { title: "Updated" },
      },
      {
        method: "DELETE",
        path: `/goal/goal_1?directory=${dir}&__r31_bogus=1`,
      },
      {
        method: "POST",
        path: `/config/proxy/test?directory=${dir}&__r31_bogus=1`,
        body: { proxy: { url: "http://127.0.0.1:7890" } },
      },
      {
        method: "GET",
        path: `/work-ledger/selection/task/tsk_00000000000000000000000000?directory=${dir}&__r31_bogus=1`,
      },
      {
        method: "PATCH",
        path: `/work-ledger/project/proj_1/pin?directory=${dir}&__r31_bogus=1`,
        body: { pinned: true },
      },
      {
        method: "PATCH",
        path: `/work-ledger/item/task/tsk_00000000000000000000000000/pin?directory=${dir}&__r31_bogus=1`,
        body: { pinned: true },
      },
    ]

    for (const item of cases) {
      const response = await app.request(item.path, {
        method: item.method,
        ...(item.body
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(item.body),
            }
          : {}),
      })
      const payload = await response.json().catch(() => null)
      expect(response.status, `${item.method} ${item.path} => ${JSON.stringify(payload)}`).toBe(400)
      expect(payload).toMatchObject({ success: false })
    }
  }, 30_000)
})
