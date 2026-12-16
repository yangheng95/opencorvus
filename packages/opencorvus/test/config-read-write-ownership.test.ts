import { afterEach, beforeEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { Global } from "@/global"
import { MCP } from "@/mcp"
import { Plugin } from "@/plugin"
import { Instance } from "@/project/instance"
import { Process } from "@/util/process"
import { parse } from "jsonc-parser"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const schema = "https://opencorvus.ai/config.json"
const baseline = { $schema: schema, prompt_profile: { active: "base" }, permission_mode: "ask" }
const globalFile = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)

beforeEach(async () => {
  await fs.mkdir(Global.Path.config, { recursive: true })
  await fs.writeFile(globalFile, JSON.stringify(baseline))
  Config.global.reset()
  await Config.state.resetAll()
})

afterEach(async () => {
  Config.TestHooks.afterSourceSnapshotRead = undefined
  Config.TestHooks.afterSourceSnapshotParsed = undefined
  await resetMemoryDatabase()
})

for (const [scope, representation] of [
  ["project", "schema"],
  ["project", "legacy-capabilities"],
  ["global", "schema"],
] as const) {
  test(`${scope} ${representation} reader retains a real peer's accepted fields`, async () => {
      await using project = await memoryProject()
      const projectFile = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
      await fs.mkdir(path.dirname(projectFile), { recursive: true })
      await fs.writeFile(projectFile, JSON.stringify({ $schema: schema, prompt_profile: { active: "base" } }))
      await Instance.provideProjectIdentity({ directory: project.path, fn: () => undefined })
      const target = scope === "project" ? projectFile : globalFile
      const initial =
        representation === "schema"
          ? { username: "reader-before", permission_mode: "full_access", prompt_profile: { active: "base" } }
          : {
              $schema: schema,
              username: "reader-before",
              permission_mode: "full_access",
              primary_assistant_capabilities: { chat: { skill_refs: [] } },
              prompt_profile: { active: "base" },
            }
      await fs.writeFile(target, JSON.stringify(initial))
      Config.global.reset()
      await Config.state.resetAll()
      let peer: Record<string, unknown> | undefined
      let acknowledgement: unknown
      let interleaved = false
      Config.TestHooks.afterSourceSnapshotRead = async (input) => {
        if (interleaved || path.resolve(input.path) !== path.resolve(target)) return
        interleaved = true
        const patch = {
          username: "peer-after",
          permission_mode: "ask",
          ...(scope === "project" ? { agent: { coding: { description: "peer-after" } } } : {}),
        }
        const result = await Process.runHost(
          [
            process.execPath,
            "run",
            path.join(import.meta.dir, "fixture", "config-peer-writer.ts"),
            scope,
            project.path,
            JSON.stringify(patch),
          ],
          {
            cwd: path.resolve(import.meta.dir, ".."),
            env: { ...process.env },
            owner: "config-read-write-peer",
            stdin: "ignore",
            inactivityTimeoutMs: 30000,
          },
        )
        acknowledgement = JSON.parse(result.stdout.toString())
        peer = JSON.parse(await fs.readFile(target, "utf8"))
      }
      try {
        const read = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
        const saved = JSON.parse(await fs.readFile(target, "utf8"))
        expect({
          interleaved,
          acknowledgement,
          reader: { username: read.username, mode: read.permission_mode },
        }).toEqual({
          interleaved: true,
          acknowledgement: scope === "project" ? { description: "peer-after" } : { username: "peer-after" },
          reader: { username: "peer-after", mode: "ask" },
        })
        expect(saved).toEqual(peer)
      } finally {
        Config.TestHooks.afterSourceSnapshotRead = undefined
      }
    }, 60000)
}

test("a global hook uses the current environment value from the same authored configuration", async () => {
  await using project = await memoryDirectory()
  const variable = "OPENCORVUS_TEST_PUBLIC_HOOK_NAME"
  const previous = process.env[variable]
  const command = `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { command: 'echo {env:${variable}}' } }))"`
  const authored = JSON.stringify({ ...baseline, hooks: { PreToolUse: [{ matcher: "bash", command }] } })
  try {
    process.env[variable] = "first"
    await fs.writeFile(globalFile, authored)
    await Instance.provide({ directory: project.path, fn: async () => {
      const run = (callID: string) => Plugin.trigger(
        "tool.execute.before",
        { sessionID: "ses_config", tool: "bash", callID },
        { args: { command: "echo original" } },
      )
      expect((await run("before")).args).toEqual({ command: "echo first" })
      process.env[variable] = "later"
      expect((await run("after")).args).toEqual({ command: "echo later" })
      expect(await fs.readFile(globalFile, "utf8")).toBe(authored)
    } })
  } finally {
    await fs.writeFile(globalFile, JSON.stringify(baseline))
    if (previous === undefined) delete process.env[variable]
    else process.env[variable] = previous
  }
})

test("a dependent file participates in snapshot publication, reuse and recovery", async () => {
  await using project = await memoryDirectory()
  const file = ConfigPaths.projectFile(project.path)
  const name = path.join(project.path, "public-name.txt")
  const authored = JSON.stringify({ username: "{file:../public-name.txt}" })
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(name, "initial")
  await fs.writeFile(file, authored)
  Config.TestHooks.afterSourceSnapshotParsed = async input => {
    if (path.resolve(input.path) !== file) return
    Config.TestHooks.afterSourceSnapshotParsed = undefined
    await fs.writeFile(name, "updated")
  }
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const first = (await Config.get()).username
    await fs.writeFile(name, "changed")
    const current = (await Config.get()).username
    const declared = (await Config.getProject()).username
    expect({ first, current, declared }).toEqual({ first: "updated", current: "changed", declared: "changed" })
    await fs.unlink(name)
    await expect(Config.get()).rejects.toMatchObject({ name: "ConfigInvalidError", data: { path: file } })
    await fs.writeFile(name, "literal {file:../public-name.txt}")
    expect((await Config.get()).username).toBe("literal {file:../public-name.txt}")
    expect(await fs.readFile(file, "utf8")).toBe(authored)
  } })
})

test("ordinary reads retain the complete authored schema-less source", async () => {
  await using project = await memoryProject()
  const target = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
  const authored = '// Kept by the config owner\n{ "username": "authored", "prompt_profile": { "active": "base" } }\n'
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, authored)
  const read = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
  expect({ username: read.username, source: await fs.readFile(target, "utf8") }).toEqual({
    username: "authored",
    source: authored,
  })
})

test("legacy conversation capability migration retains comments and literal references", async () => {
  await using project = await memoryProject()
  const target = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(path.join(project.path, "public-name.txt"), "reference-name")
  const authored =
    "// Keep this authored comment\n" +
    JSON.stringify({
      username: "{file:../public-name.txt}",
      permission_mode: "ask",
      primary_assistant_capabilities: { chat: { skill_refs: [] } },
      prompt_profile: { active: "base" },
    })
  await fs.writeFile(target, authored)
  const read = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
  const text = await fs.readFile(target, "utf8")
  expect({
    username: read.username,
    mode: read.permission_mode,
    chatSkills: read.primary_assistant_capabilities?.chat?.skills,
  }).toEqual({
    username: "reference-name",
    mode: "ask",
    chatSkills: { policy: "explicit" },
  })
  expect(text).toContain("// Keep this authored comment")
  expect(parse(text)).toEqual({
    username: "{file:../public-name.txt}",
    permission_mode: "ask",
    primary_assistant_capabilities: { chat: { skills: { policy: "explicit" } } },
    prompt_profile: { active: "base" },
  })
})

for (const scope of ["project", "global"] as const) {
  test(`${scope} atomic owner settles source reads within its callback`, async () => {
    await using project = await memoryProject()
    const projectFile = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
    await fs.mkdir(path.dirname(projectFile), { recursive: true })
    await fs.writeFile(
      projectFile,
      JSON.stringify({
        permission_mode: "full_access",
        primary_assistant_capabilities: { chat: { skill_refs: [] } },
        prompt_profile: { active: "base" },
      }),
    )
    await fs.writeFile(globalFile, JSON.stringify({ permission_mode: "ask", prompt_profile: { active: "base" } }))
    const observed: string[] = []
    const saved = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        const patch = async () => {
          const read = await Config.get()
          const global = await Config.global()
          observed.push(read.permission_mode, global.permission_mode)
          return { username: `${scope}-accepted` }
        }
        if (scope === "global") return Config.updateGlobalPatchAtomic(patch)
        const { source, effective } = await Config.updateProjectPatchAtomic(patch)
        expect(effective).toMatchObject({ username: "project-accepted", permission_mode: "full_access" })
        return source
      },
    })
    const target = scope === "project" ? projectFile : globalFile
    const source = parse(await fs.readFile(target, "utf8"))
    expect({
      username: saved.username,
      observed,
      source: { username: source.username, mode: source.permission_mode, schema: source.$schema },
    }).toEqual({
      username: `${scope}-accepted`,
      observed: ["full_access", "ask"],
      source: { username: `${scope}-accepted`, mode: scope === "project" ? "full_access" : "ask", schema },
    })
  }, 30000)
}

test("project and global peer owners converge cleanly", async () => {
  await using project = await memoryProject()
  const projectFile = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
  await fs.mkdir(path.dirname(projectFile), { recursive: true })
  await fs.writeFile(
    projectFile,
    JSON.stringify({
      permission_mode: "ask",
      primary_assistant_capabilities: { chat: { skill_refs: [] } },
      prompt_profile: { active: "base" },
    }),
  )
  await fs.writeFile(globalFile, JSON.stringify({ permission_mode: "full_access", prompt_profile: { active: "base" } }))
  const results = await Promise.allSettled(
    (["project", "global"] as const).map((scope) =>
      Process.runHost(
        [
          process.execPath,
          "run",
          path.join(import.meta.dir, "fixture", "config-peer-writer.ts"),
          scope,
          project.path,
          JSON.stringify({
            username: `${scope}-accepted`,
            ...(scope === "project" ? { agent: { coding: { description: "project-accepted" } } } : {}),
          }),
        ],
        {
          cwd: path.resolve(import.meta.dir, ".."),
          env: { ...process.env },
          owner: `config-legacy-${scope}-peer`,
          stdin: "ignore",
          inactivityTimeoutMs: 30000,
        },
      ),
    ),
  )
  expect(
    results.map((result) =>
      result.status === "fulfilled" ? JSON.parse(result.value.stdout.toString()) : String(result.reason),
    ),
  ).toEqual([{ description: "project-accepted" }, { username: "global-accepted" }])
  const sources = await Promise.all(
    [projectFile, globalFile].map(async (file) => parse(await fs.readFile(file, "utf8"))),
  )
  expect(
    sources.map((source) => ({ username: source.username, mode: source.permission_mode, schema: source.$schema })),
  ).toEqual([
    { username: "project-accepted", mode: "ask", schema },
    { username: "global-accepted", mode: "full_access", schema },
  ])
}, 60000)

test("removing a disabled local server returns the sparse committed project source", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({
      username: "local-owner",
      mcp: { example: { type: "local", command: ["echo", "ready"], enabled: false } },
    })
    const saved = await MCP.removeConfigured({ names: ["example"] })
    const stored = parse(await fs.readFile(Config.projectConfigFile(), "utf8"))
    expect(saved).toEqual(stored)
    expect(stored).toMatchObject({ username: "local-owner", mcp: {} })
  } })
}, 60_000)

test("MCP owner commits the current metadata and preserves migrated authored fields", async () => {
  await using project = await memoryProject()
  const target = path.join(project.path, ".opencorvus", ConfigPaths.CANONICAL_FILE_NAME)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(
    target,
    "// Preserve MCP settings\n" +
      JSON.stringify({
        username: "mcp-author",
        permission_mode: "full_access",
        primary_assistant_capabilities: { chat: { skill_refs: [] } },
      }),
  )
  expect(
    await Config.writeMcpConfigEntry("public", { type: "local", command: ["echo", "ready"], enabled: false }, target),
  ).toBe(target)
  const text = await fs.readFile(target, "utf8")
  expect(text).toContain("// Preserve MCP settings")
  expect(parse(text)).toEqual({
    $schema: schema,
    username: "mcp-author",
    permission_mode: "full_access",
    primary_assistant_capabilities: { chat: { skills: { policy: "explicit" } } },
    mcp: { public: { type: "local", command: ["echo", "ready"], enabled: false } },
  })
})

test("command-line registration retains legacy native ownership when a new external browser is added", async () => {
  await using project = await memoryProject()
  const file = ConfigPaths.projectFile(project.path)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({
    mcp: { browser: { enabled: false } },
    primary_assistant_capabilities: { chat: { mcp_servers: { disabled: ["browser"] } } },
  }))
  const external = { type: "local" as const, command: ["vendor", "serve"], enabled: false }
  await Config.writeMcpConfigEntry("browser", external, file)
  const written = parse(await fs.readFile(file, "utf8"))
  expect(written).toMatchObject({
    mcp: { browser: external }, browser: { enabled: false },
    agent: { chat: { permission: { browser_observe: "deny" } } },
    primary_assistant_capabilities: { chat: { mcp_servers: { disabled: [] } } },
  })
  expect(await Config.snapshotForProject(project.path)).toMatchObject({
    mcp: { browser: external }, browser: { enabled: false }, agent: { chat: { permission: { browser_observe: "deny" } } },
  })
}, 30_000)
