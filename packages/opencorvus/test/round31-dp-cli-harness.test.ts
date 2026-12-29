import { afterEach, expect, test } from "bun:test"
import { EOL } from "node:os"
import path from "node:path"
import { registeredCommandNames } from "@/cli/command-info"
import { formatCliFailure } from "@/cli/error"
import { local } from "@/cli/interactive/i18n"
import { assertValidCliBooleanFlags, executionInvocation } from "@/cli/run-error"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { sessionDeletionEventID } from "@/session/retention-read"
import { SessionTable } from "@/session/session.sql"
import { Database, eq } from "@/storage/db"
import { currentTestChildEnvironment } from "./fixture/current-test-child-environment"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase, 60_000)

async function cli(directory: string, ...args: string[]) {
  const child = Bun.spawn([
    process.execPath, "run", "--no-env-file",
    `--tsconfig-override=${path.resolve(import.meta.dir, "../tsconfig.json")}`,
    path.resolve(import.meta.dir, "../src/index.ts"), ...args,
  ], {
    cwd: directory,
    env: currentTestChildEnvironment({ OPENCORVUS_LANG: "en-US", NO_COLOR: "1" }),
    stdin: "ignore", stdout: "pipe", stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  return { exit, stdout: stdout.trim(), stderr: stderr.trim() }
}

const conflict = "Conflicting --yes values: specify true or false, not both"

test("DP-01 validates effective confirmation values for each delete alias before parsing", () => {
  for (const command of ["delete", "rm", "remove"]) {
    const start = ["session", command, "ses_example"]
    for (const yes of [["-y"], ["-yy"], ["-y=true"], ["-y", "true"], ["--yes"], ["--yes=true"], ["--no-yes=false"], ["--y"]]) {
      for (const no of [["-y=false"], ["-y", "false"], ["--no-yes"], ["--yes=false"], ["--no-yes=true"], ["--no-y"]]) {
        expect(() => assertValidCliBooleanFlags([...start, ...yes, ...no])).toThrow(conflict)
        expect(() => assertValidCliBooleanFlags([...start, ...no, ...yes])).toThrow(conflict)
      }
    }
    expect(() => assertValidCliBooleanFlags([...start, "-y=1"])).toThrow('Invalid -y value "1": must be true or false')
    const args = [...start, "--no-yes=true", "-y", "false", "--", "--no-yes=false", "-y"]
    assertValidCliBooleanFlags(args)
    expect(executionInvocation(args).args).toEqual([...start, "--yes=false", "-y", "false", "--", "--no-yes=false", "-y"])
  }
})

test("DP-01 and DP-07 preserve the session on invalid input, delete once and fence snapshot reimport", async () => {
  await using project = await memoryProject()
  const info = await Instance.provideProjectIdentity({
    directory: project.path,
    fn: () => Session.create({ kind: "assistant", title: "Confirm once" }),
  })
  const file = path.join(project.path, "snapshot.json")
  await Bun.write(file, JSON.stringify({ schemaVersion: 1, info, messages: [] }))
  await Database.awaitEffectIdle(10_000)
  Database.close()
  const row = () => Database.use((db) => db.select({ id: SessionTable.id, title: SessionTable.title })
    .from(SessionTable).where(eq(SessionTable.id, info.id)).get())
  for (const [command, ...flags] of [
    ["delete", "--no-yes", "-y"],
    ["delete", "-y", "--no-yes"],
    ["delete", "--no-yes", "--yes"],
    ["rm", "--no-yes", "-y=true"],
    ["remove", "-y", "false", "--yes"],
  ]) {
    expect(await cli(project.path, "session", command, info.id, ...flags)).toMatchObject({ exit: 1, stderr: conflict })
    expect(row()).toEqual({ id: info.id, title: info.title })
  }
  expect(await cli(project.path, "session", "rm", info.id, "--all", "-y")).toMatchObject({
    exit: 1, stderr: "Error: Cannot combine a session ID with --all or --search",
  })
  expect(await cli(project.path, "session", "remove", info.id, "--no-yes=true")).toMatchObject({
    exit: 3,
    stderr: "Error: Interactive terminal required to confirm session deletion. Re-run with --yes to confirm non-interactively.",
  })
  expect(row()).toEqual({ id: info.id, title: info.title })
  Database.close()
  const deleted = await cli(project.path, "session", "delete", info.id, "-y")
  expect(deleted.exit, deleted.stderr).toBe(0)
  expect(deleted.stdout + deleted.stderr).toContain("1 physically deleted")
  const event = sessionDeletionEventID(info.id)
  expect(event).toBeString()
  expect(await cli(project.path, "import", file)).toMatchObject({
    exit: 1,
    stderr: "Error: This session is being deleted or has been deleted. A deleted session ID cannot be reused or reimported. Use a new session ID.",
  })
  expect(sessionDeletionEventID(info.id)).toBe(event)
}, 240_000)

test("DP-07 prints actionable validation diagnostics and publishes a terminal managed startup failure", async () => {
  await using directory = await memoryDirectory()
  const receipt = path.join(directory.path, "failure.json")
  const pair = "Error: --startup-receipt and --startup-occurrence must be provided together"
  for (const args of [["--startup-receipt", receipt], ["--startup-occurrence", "incomplete"]]) {
    expect(await cli(directory.path, "serve", ...args)).toMatchObject({ exit: 1, stderr: pair })
  }
  const watchdog = "--watchdog-interval-ms requires --parent-pid and --parent-process-instance-id"
  const occurrenceID = crypto.randomUUID()
  const failed = await cli(directory.path, "serve", "--startup-receipt", receipt,
    "--startup-occurrence", occurrenceID, "--watchdog-interval-ms", "100")
  expect(failed).toMatchObject({ exit: 1, stderr: "Error: " + watchdog })
  expect(await Bun.file(receipt).json()).toMatchObject({ schemaVersion: 1, occurrenceID, outcome: "failed", error: watchdog })
  expect(await cli(directory.path, "--strict-command", "unknown-command")).toMatchObject({
    exit: 1,
    stderr: `Error: Unknown command "unknown-command". Pass \`opencorvus run ...\` to send a prompt, or use a registered command: ${registeredCommandNames().join(", ")}.`,
  })
  expect(formatCliFailure(new TypeError("internal failure"), "runtime.log")).toBe(
    local("Unexpected error. See the log at ", "发生意外错误，请查看日志 ") + "runtime.log" + EOL + "internal failure",
  )
}, 180_000)
