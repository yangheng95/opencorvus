import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { memoryProject } from "../fixture/memory"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { local } from "../../src/cli/interactive/i18n"
import { reviewTarget } from "../../src/cli/execution/review"
import { eligible } from "../../src/cli/execution/session"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Server } from "../../src/server/server"

function cli(dir: string, ...args: string[]) {
  const child = Bun.spawn(
    [
      process.execPath,
      path.resolve(import.meta.dir, "../../src/index.ts"),
      ...args,
      "-C",
      dir,
      ...(args[0] === "resume" ? [] : ["--json"]),
    ],
    {
      cwd: path.resolve(import.meta.dir, "../.."),
      env: currentTestChildEnvironment(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const deadline = setTimeout(() => child.kill(), 45000)
  return Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
    .then(([exit, out, err]) => {
      if (!out.trim()) throw new Error(JSON.stringify({ exit, err }))
      return { exit, data: JSON.parse(out), err }
    })
    .finally(() => clearTimeout(deadline))
}

test("configuration operations preserve comments, read nested keys and redact values", async () => {
  await using project = await memoryProject("config-cli")
  const command = (...args: string[]) => cli(project.path, "config", ...args, "--project")
  const file = (await command("path")).data
  expect(file).toBe(path.join(project.path, ".opencorvus", "opencorvus.jsonc"))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(
    file,
    '{\n  // keep this setting\n  "server": {"port": 7878},\n  "provider": {"local": {"options": {"apiKey": "example"}}}\n}\n',
  )
  expect((await command("set", "server.port", "9080")).data).toMatchObject({ action: "set", key: "server.port" })
  expect((await command("get", "server.port")).data).toBe(9080)
  expect((await command("show")).data.provider.local.options.apiKey).toBe("<redacted>")
  expect((await command("get", "provider.local.options.apiKey")).data).toBe("<redacted>")
  expect((await command("unset", "server.port")).data).toMatchObject({ action: "unset", key: "server.port" })
  expect((await command("get", "server.port")).data).toBeNull()
  expect((await command("validate")).data.valid).toBe(true)
  expect(await fs.readFile(file, "utf8")).toContain("// keep this setting")
  await fs.writeFile(file, JSON.stringify({ server: { port: "invalid" } }))
  const failure = await command("validate")
  expect(failure.exit).toBe(1)
  expect(failure.data).toMatchObject({
    valid: false,
    scope: "project",
    path: file,
    name: "ConfigInvalidError",
    issues: [{ path: ["server", "port"], code: "invalid_type" }],
  })
}, 120000)

test("status and doctor combine terminal, workspace, database, provider and capability reports", async () => {
  await using project = await memoryProject("diagnostics-cli")
  const status = await cli(project.path, "status")
  expect(status.data).toMatchObject({
    directory: project.path,
    database: { healthy: true },
    pending: { permissions: 0, questions: 0 },
  })
  const doctor = await cli(project.path, "doctor", "--refresh")
  expect(doctor.data.items.map((item: { id: string }) => item.id)).toEqual(
    expect.arrayContaining([
      "cli",
      "config",
      "terminal",
      "credentials",
      "model",
      "git",
      "rg",
      "database",
      "mcp",
      "sandbox",
      "server",
      "os_sandbox",
    ]),
  )
  expect(doctor.data.workspace.directory).toBe(project.path)
  const settings = path.join(project.path, ".opencorvus", "opencorvus.jsonc")
  await fs.mkdir(path.dirname(settings), { recursive: true })
  await fs.writeFile(settings, JSON.stringify({ model: "m4-unavailable/model" }))
  const unavailable = await cli(project.path, "status")
  expect(unavailable.data).toMatchObject({
    model: "m4-unavailable/model",
    runnable: false,
    database: { healthy: true },
    server: { attached: false },
  })
}, 120000)

test("review scopes are explicit Git comparisons", () => {
  expect(reviewTarget({ base: "origin/main" })).toEqual({ kind: "base", revision: "origin/main" })
  expect(reviewTarget({ commit: "abcd1234" })).toEqual({ kind: "commit", revision: "abcd1234" })
  expect(reviewTarget({ uncommitted: true })).toEqual({ kind: "uncommitted" })
  expect(() => reviewTarget({ base: "main", commit: "abcd1234" })).toThrow(local("Choose one", "请选择"))
})

test("generic continuation selects only a live assistant root", () => {
  const choices = [
    { kind: "root", time: { created: 1, updated: 1 } },
    { kind: "mission", time: { created: 1, updated: 1 } },
    { kind: "assistant", time: { created: 1, updated: 1, archived: 1 } },
    { kind: "assistant", parentID: "ses_parent", time: { created: 1, updated: 1 } },
    { kind: "assistant", time: { created: 1, updated: 1 } },
  ] as const
  expect(choices.filter(eligible)).toEqual([{ kind: "assistant", time: { created: 1, updated: 1 } }])
})

test("resume and fork select the eligible root via the real server", async () => {
  await using project = await memoryProject("selection-cli")
  const root = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Eligible" })
      await Session.create({ kind: "root", title: "Task" })
      const archived = await Session.create({ kind: "assistant", title: "Archived" })
      await Session.setArchived({ sessionID: archived.id, time: Date.now() })
      return session
    },
  })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  try {
    const sdk = createOpenCorvusClient({ baseUrl: server.url.origin, directory: project.path })
    await sdk.mission.createDraft(
      { productPillar: "code", title: "Mission", request: "Inspect" },
      { throwOnError: true },
    )
    const resumed = await cli(project.path, "resume", "--last", "--attach", server.url.origin, "--format=json")
    expect(resumed.data.sessionID).toBe(root.id)
    const forked = await cli(project.path, "fork", "--last", "--attach", server.url.origin, "--title", "Branch")
    const fork = await Session.get(forked.data.sessionID)
    expect(fork.title).toBe("Branch")
    expect(Session.forkLineage(fork.metadata)?.sourceSessionID).toBe(root.id)
  } finally {
    await server.stop(true)
  }
}, 60000)
