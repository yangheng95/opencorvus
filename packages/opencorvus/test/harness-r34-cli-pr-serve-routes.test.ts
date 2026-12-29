import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import type { ArgumentsCamelCase } from "yargs"
import { parseCliPositiveInt, serverAddress } from "@/cli/cmd/attach-options"
import { parsePrNumber } from "@/cli/cmd/pr"
import { handleServeCommand, type ServeOptions } from "@/cli/cmd/serve-impl"
import { targetDirectory } from "@/cli/cmd/session-history"
import { CliValidationTypeError } from "@/cli/error"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const PKG_DIR = path.resolve(import.meta.dir, "..")

const ENTRY = path.join(PKG_DIR, "src/index.ts")

function runCliSubprocess(
  args: string[],
  options: { home: string; cwd?: string; extraEnv?: Record<string, string> },
) {
  const proc = Bun.spawnSync([process.execPath, "--no-env-file", ENTRY, ...args], {
    cwd: options.cwd ?? PKG_DIR,
    env: {
      ...currentTestChildEnvironment(),
      OPENCORVUS_HOME: options.home,
      OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "true",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      ...options.extraEnv,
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
}, 30_000)

describe("R34 harness positive contract tests", () => {
  test("R34-01: pr number parser and CLI reject non-positive/non-integer pull request numbers immediately", async () => {
    expect(parsePrNumber("42")).toBe(42)
    expect(parsePrNumber(7)).toBe(7)
    for (const invalid of ["abc", "0", "-5", "1.5", "", Number.NaN, 0, -1]) {
      expect(() => parsePrNumber(invalid)).toThrow(CliValidationTypeError)
    }

    await using home = await memoryDirectory("r34-pr-cli")
    await using project = await memoryProject("r34-pr-repo")
    for (const arg of ["abc", "0", "-5", "1.5"]) {
      const res = runCliSubprocess(["pr", arg], { home: home.path, cwd: project.path })
      expect(res.exitCode, `pr ${arg}`).toBe(1)
      expect(res.stderr.trim(), `pr ${arg}`).toBe("number requires a positive integer up to 2147483647")
    }
  }, 45_000)

  test("R34-02: attach-options, managed serve flags, debug work-artifact, and duplicate --dir report direct CLI diagnostics and preserve startup receipts", async () => {
    // 1. Direct helper contracts: CliValidationTypeError (also instanceof TypeError with name "TypeError")
    for (const fn of [
      () => serverAddress("not-a-valid-url"),
      () => parseCliPositiveInt("abc", "--watchdog-interval-ms"),
      () => targetDirectory(["a", "b"] as unknown as string),
    ]) {
      let caught: unknown
      try {
        fn()
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(CliValidationTypeError)
      expect(caught).toBeInstanceOf(TypeError)
      expect((caught as Error).name).toBe("TypeError")
    }

    // 2. Managed serve startup failure publishes terminal receipt AND throws CliValidationTypeError
    await using home = await memoryDirectory("r34-serve-cli")
    const receiptPath = path.join(home.path, "occ-r34.startup.json")
    let serveErr: unknown
    try {
      await handleServeCommand({
        _: ["serve"],
        $0: "opencorvus",
        "startup-receipt": receiptPath,
        "startup-occurrence": "occ-r34",
        "parent-pid": Number.NaN,
        "parent-process-instance-id": "inst-r34",
      } as unknown as ArgumentsCamelCase<ServeOptions>)
    } catch (err) {
      serveErr = err
    }
    expect(serveErr).toBeInstanceOf(CliValidationTypeError)
    expect((serveErr as Error).message).toBe("Managed serve requires a positive safe-integer --parent-pid")
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8")) as {
      outcome: string
      occurrenceID: string
      error: string
    }
    expect(receipt).toMatchObject({
      outcome: "failed",
      occurrenceID: "occ-r34",
      error: "Managed serve requires a positive safe-integer --parent-pid",
    })

    // 3. End-to-end CLI subprocess diagnostics without unexpected-error crash banners
    const badEnvUrl = runCliSubprocess(["ledger", "list"], {
      home: home.path,
      extraEnv: { OPENCORVUS_URL: "not-a-valid-url" },
    })
    expect(badEnvUrl.exitCode).toBe(1)
    expect(badEnvUrl.stderr.trim()).toBe("Error: --attach / --url requires a valid HTTP(S) server address")

    const badParentPid = runCliSubprocess(
      ["serve", "--parent-pid", "-5", "--parent-process-instance-id", "inst-r34"],
      { home: home.path },
    )
    expect(badParentPid.exitCode).toBe(1)
    expect(badParentPid.stderr.trim()).toBe("Error: Managed serve requires a positive safe-integer --parent-pid")

    const badWatchdog = runCliSubprocess(
      ["serve", "--parent-pid", "1234", "--parent-process-instance-id", "inst-r34", "--watchdog-interval-ms", "abc"],
      { home: home.path },
    )
    expect(badWatchdog.exitCode).toBe(1)
    expect(badWatchdog.stderr.trim()).toBe("Error: --watchdog-interval-ms requires a positive integer up to 2147483647")

    const debugArtifact = runCliSubprocess(["debug", "work-artifact-lifecycle"], { home: home.path })
    expect(debugArtifact.exitCode).toBe(1)
    expect(debugArtifact.stderr.trim()).toBe(
      "Error: Packaged Work Artifact acceptance is available only to the isolated release checker",
    )
  }, 60_000)

  test("R34-03: remaining clean zero-param HTTP routes reject unknown query keys with 400 while preserving valid reads and ?directory= routing", async () => {
    await using project = await memoryProject("r34-strict-routes")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path }

    // 1. Directory-free global and server-level zero-param routes reject unknown query keys with 400 and return 200 cleanly
    for (const route of ["/global/agents", "/global/skill/market", "/global/composer-references", "/log/files", "/log/export"]) {
      const bogus = await app.request(`http://localhost${route}?__r34_bogus=1`, { method: "GET" })
      expect(bogus.status, `${route} bogus`).toBe(400)
      expect(await bogus.json(), `${route} bogus`).toMatchObject({
        success: false,
        error: [{ code: "unrecognized_keys" }],
      })

      const valid = await app.request(`http://localhost${route}`, { method: "GET" })
      expect(valid.status, `${route} valid`).toBe(200)
    }

    // 2. Project-scoped zero-param routes reject unknown query keys with 400 and preserve ?directory= routing
    for (const route of ["/skill/market", "/path"]) {
      const bogus = await app.request(`http://localhost${route}?__r34_bogus=1`, {
        method: "GET",
        headers,
      })
      expect(bogus.status, `${route} bogus`).toBe(400)
      expect(await bogus.json(), `${route} bogus`).toMatchObject({
        success: false,
        error: [{ code: "unrecognized_keys" }],
      })

      const valid = await app.request(`http://localhost${route}?directory=${encodeURIComponent(project.path)}`, {
        method: "GET",
      })
      expect(valid.status, `${route} valid`).toBe(200)
    }

    // 3. GET /lifecycle/:occurrenceID rejects unknown query keys with 400 and preserves 404 lookup on valid query
    const lifecycleBogus = await app.request(
      "http://localhost/lifecycle/occ_00000000000000000000000000?__r34_bogus=1",
      { method: "GET", headers },
    )
    expect(lifecycleBogus.status).toBe(400)
    expect(await lifecycleBogus.json()).toMatchObject({
      success: false,
      error: [{ code: "unrecognized_keys" }],
    })

    const lifecycleMissing = await app.request("http://localhost/lifecycle/occ_00000000000000000000000000", {
      method: "GET",
      headers,
    })
    expect(lifecycleMissing.status).toBe(404)
    expect(await lifecycleMissing.json()).toEqual({ ok: false })
  }, 30_000)
})
