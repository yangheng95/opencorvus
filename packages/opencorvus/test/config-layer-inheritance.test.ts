import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Hono } from "hono"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserSessionParamsSchema } from "@/browser-use/protocol"
import { BrowserUseService } from "@/browser-use/service"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { CapabilityRules } from "@/capability/rules"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { EffectiveConfig } from "@/config/effective"
import { SessionContext } from "@/session/context"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ConfigRoutes } from "@/server/routes/config"
import { serverErrorResponse } from "@/server/error-handler"
import { Bus } from "@/bus"
import { PermissionAuthority } from "@/permission/authority"
import { PermissionPolicyTable } from "@/permission/permission.sql"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { SkillManager } from "@/skill/manager"
import { removeProvider } from "@/provider/removal"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

const globalFile = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
const baseline = {
  prompt_profile: { active: "base" },
  permission_mode: "ask",
  experimental: {
    auto_question: false,
    memory: { document_token_limit: 5000, organizer_input_token_budget: 16000, pending_availability_limit: 50 },
  },
  terminal: {
    profiles: { public: { label: "Public", command: "powershell", args: ["-NoProfile"], env: { MODE: "public" } } },
  },
}
const inheritedMemory = {
  ...baseline.experimental.memory,
  global_token_limit: 1500,
  rollout_idle_ms: 15_000,
  max_rollout_age_days: 14,
  max_unused_days: 30,
  max_rollouts_for_consolidation: 64,
}
const originalEnvironment = {
  OPENCORVUS_CONFIG_CONTENT: process.env.OPENCORVUS_CONFIG_CONTENT,
  OPENCORVUS_CONFIG_DIR: process.env.OPENCORVUS_CONFIG_DIR,
  OPENCORVUS_DISABLE_PROJECT_CONFIG: process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG,
}
beforeEach(async () => {
  await fs.mkdir(Global.Path.config, { recursive: true })
  await fs.writeFile(globalFile, JSON.stringify(baseline))
  Config.global.reset()
})
afterEach(async () => {
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await Instance.disposeAll()
  await resetMemoryDatabase()
  await fs.rm(globalFile, { force: true })
  Config.global.reset()
})

async function source(directory: string, value: unknown) {
  const file = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(file), { recursive: true })
  if (value !== undefined) await fs.writeFile(file, typeof value === "string" ? value : JSON.stringify(value))
  return file
}
function selected(config: Config.Info) {
  return { profile: config.prompt_profile.active, mode: config.permission_mode }
}
async function invalid(operation: Promise<unknown>) {
  try {
    await operation
  } catch (error) {
    expect(Config.InvalidError.isInstance(error as Error)).toBe(true)
    return (error as InstanceType<typeof Config.InvalidError>).data
  }
  throw new Error("Expected the explicit ConfigInvalidError contract")
}

describe.serial("declared configuration layers and effective defaults", () => {
  for (const [name, value] of [
    ["absent", undefined],
    ["empty", ""],
    ["whitespace", " \n\t"],
    ["empty object", {}],
    ["unrelated username", { username: "public-project" }],
  ] as const) {
    test(`${name} project source preserves explicit global profile and permission`, async () => {
      await using project = await memoryProject()
      await source(project.path, value)
      expect(selected(await Config.snapshotForProject(project.path))).toEqual({ profile: "base", mode: "ask" })
    })
  }

  test("a 64-hop descendant inherits its root and remains usable in the owning project", async () => {
    await using project = await memoryProject("deep-overlay")
    await Instance.provide({ directory: project.path, fn: async () => {
      const overlay = { model: "controlled/deep-root" }
      const root = await Session.createNext({
        kind: "assistant", directory: project.path, title: "Root", metadata: { configOverlay: overlay },
      })
      let leaf = root
      const ids = [root.id]
      for (let hop = 1; hop <= 64; hop++) {
        leaf = await Session.createNext({
          kind: "assistant", parentID: leaf.id, directory: project.path, title: `Hop ${hop}`,
        })
        ids.unshift(leaf.id)
      }
      const target = { sessionID: leaf.id, projectID: root.projectID }
      expect(await EffectiveConfig.overlay(target)).toEqual(overlay)
      expect(await Session.assertLineageInProject(target)).toMatchObject({ id: leaf.id, parentID: ids[1], title: "Hop 64" })
      const read = Database.transaction(db => {
        using queries = spyOn(db, "select")
        const chain = Session.lineageInProjectInTransaction(db, target)
        return { ids: chain.map(node => node.id), reads: queries.mock.calls.length }
      })
      expect(read).toEqual({ ids, reads: 1 })
      const id = Identifier.descending("session")
      await expect(Session.prepareNext({ id, kind: "assistant", directory: project.path, parentID: leaf.id }))
        .rejects.toThrow(`Session parent chain for ${id} exceeds 64 hops`)
    } })
  }, 90_000)

  test("explicit descendants resolve their current root overlay and owning project across directories", async () => {
    await using owner = await memoryProject("configuration-owner")
    await using unrelated = await memoryProject("unrelated-configuration")
    await source(owner.path, { username: "owner", agent: { chat: { temperature: 0.1 } } })
    await source(unrelated.path, { username: "other" })
    const directory = path.join(owner.path, "execution")
    await fs.mkdir(directory)
    const { root, leaf } = await Instance.provide({ directory: owner.path, fn: async () => {
      const root = await Session.createNext({
        kind: "assistant", directory, title: "Root",
        metadata: { configOverlay: { model: "controlled/root", agent: { chat: { temperature: 0.2 } } } },
      })
      const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Child" })
      const leaf = await Session.create({ kind: "assistant", parentID: child.id, title: "Nested child" })
      return { root, leaf }
    } })
    await Instance.provide({ directory: unrelated.path, fn: async () => {
      const ambient = await Session.create({ kind: "assistant", metadata: { configOverlay: { model: "controlled/other" } } })
      const target = { sessionID: leaf.id }
      await SessionContext.provide(ambient, async () => {
        expect(await EffectiveConfig.effective()).toMatchObject({ username: "other", model: "controlled/other" })
        expect(await EffectiveConfig.directory(target)).toBe(directory)
        expect(await EffectiveConfig.capabilityProjectDirectory(target)).toBe(owner.path)
        expect(await EffectiveConfig.base(target)).toMatchObject({ username: "owner", agent: { chat: { temperature: 0.1 } } })
        expect(await EffectiveConfig.effective(target)).toMatchObject({
          username: "owner", model: "controlled/root", agent: { chat: { temperature: 0.2 } },
        })
      })
    } })
    await Instance.provide({ directory: owner.path, fn: async () => {
      await Session.mergeMetadata({ sessionID: root.id, patch: { configOverlay: { model: "controlled/revised" } } })
      await SessionContext.provide(leaf, async () => {
        expect(await EffectiveConfig.effective()).toMatchObject({
          username: "owner", model: "controlled/revised", agent: { chat: { temperature: 0.1 } },
        })
      })
    } })
  }, 30_000)

  test("live project reads follow discovery and explicit configuration directory changes", async () => {
    await using project = await memoryDirectory()
    await fs.writeFile(globalFile, JSON.stringify({ ...baseline, username: "global" }))
    await source(project.path, { username: "project", permission_mode: "full_access" })
    const extra = path.join(project.path, "extra")
    await fs.mkdir(extra)
    await fs.writeFile(path.join(extra, ConfigPaths.CANONICAL_FILE_NAME), JSON.stringify({ username: "explicit" }))
    process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "0"
    await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      const read = async () => {
        const current = await Config.get()
        return [current.username, current.permission_mode]
      }
      const values = [await read()]
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      values.push(await read())
      expect((await Config.getProject()).username).toBe("project")
      const disabled = await Config.snapshotForProject(project.path)
      expect([disabled.username, disabled.permission_mode]).toEqual(["global", "ask"])
      process.env.OPENCORVUS_CONFIG_DIR = extra
      const { discovery } = await Config.state()
      expect(await ConfigPaths.directories(Instance.directory, Instance.worktree, discovery)).toEqual([
        Global.Path.config,
        extra,
      ])
      values.push(await read())
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "0"
      values.push(await read())
      delete process.env.OPENCORVUS_CONFIG_DIR
      values.push(await read())
      expect(values).toEqual([
        ["project", "full_access"],
        ["global", "ask"],
        ["explicit", "ask"],
        ["explicit", "full_access"],
        ["project", "full_access"],
      ])
    } })
  })

  test("project discovery changed during a load is reflected in its first published value", async () => {
    await using project = await memoryDirectory()
    const file = await source(project.path, { permission_mode: "full_access" })
    const priorHook = Config.TestHooks.afterSourceSnapshotParsed
    try {
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "0"
      Config.TestHooks.afterSourceSnapshotParsed = async input => {
        if (input.path === file) process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      }
      const config = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
      expect(config.permission_mode).toBe("ask")
    } finally {
      Config.TestHooks.afterSourceSnapshotParsed = priorHook
    }
  })

  test("management reads keep the authored connection when runtime project settings are disabled", async () => {
    await using project = await memoryProject()
    const reports = { type: "local" as const, command: ["reports"], enabled: false }
    const shared = { type: "local" as const, command: ["shared"], enabled: false }
    await source(project.path, { mcp: { reports } })
    process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
    const owned = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.getProject() })
    expect(owned.mcp).toEqual({ reports })
    const runtime = await Config.snapshotForProject(project.path, { mcp: { shared } })
    expect(runtime.mcp).toEqual({ shared })
  })

  test("same-name external MCP commands survive an unrelated project edit", async () => {
    await using project = await memoryProject()
    const mcp = {
      browser: { type: "local" as const, command: ["acme", "mcp", "browser"], enabled: false, timeout: 4000 },
      computer: { type: "local" as const, command: ["vendor", "start", "/custom/mcp/computer/stdio.ts"], enabled: false },
    }
    await source(project.path, { mcp })
    await Instance.provide({ directory: project.path, fn: async () => {
      expect((await Config.getProject()).mcp).toEqual(mcp)
      await Config.updateProjectPatch({ username: "external-services" })
      expect(await Config.getProject()).toMatchObject({ mcp, username: "external-services" })
      expect((await Config.snapshotForProject(project.path)).mcp).toEqual(mcp)
    } })
  })

  test("a global MCP change preserves the owner of every registered project's existing assignments", async () => {
    await using first = await memoryProject()
    await using second = await memoryProject()
    const external = { type: "local" as const, command: ["custom", "serve"], enabled: false }
    await fs.writeFile(globalFile, JSON.stringify({ ...baseline, mcp: { browser: external } }))
    Config.global.reset()
    await source(first.path, { primary_assistant_capabilities: { chat: { mcp_servers: { disabled: ["browser"] } } } })
    await source(second.path, { primary_assistant_capabilities: { work: { mcp_servers: { disabled: ["computer"] } } } })
    const [inherited, migrated] = await Promise.all([first, second].map(({ path: directory }) =>
      Instance.provideProjectIdentity({ directory, fn: () => Config.getProject() }),
    ))
    expect(inherited?.primary_assistant_capabilities?.chat?.mcp_servers).toEqual({ disabled: ["browser"] })
    expect(migrated?.agent?.work?.permission).toMatchObject({ computer_observe: "deny" })
    const conflict = (name: string, directory: string) => ({
      name: "ConfigCandidateValidationError",
      data: { message: `Global MCP change would reassign ${name} in ${directory}. Resolve its project settings first.` },
    })
    await expect(Config.updateGlobalPatch({ mcp: { browser: null } })).rejects.toMatchObject(conflict("browser", first.path))
    await expect(Config.writeMcpConfigEntry("computer", external, globalFile))
      .rejects.toMatchObject(conflict("computer", second.path))
    await Instance.provide({ directory: second.path, fn: () => Config.updateProjectPatch({ username: "second" }) })
    await Config.writeMcpConfigEntry("computer", external, globalFile)
    expect((await Config.snapshotForProject(first.path)).primary_assistant_capabilities?.chat?.mcp_servers)
      .toEqual({ disabled: ["browser"] })
    expect(await Config.snapshotForProject(second.path)).toMatchObject({
      agent: { work: { permission: { computer_observe: "deny" } } }, mcp: { computer: external },
    })
  }, 60_000)

  test("a project disables inherited external MCP services while native tools retain their own settings", async () => {
    await using project = await memoryProject()
    const browser = { type: "local" as const, command: ["custom", "serve"], enabled: true }
    const computer = { type: "remote" as const, url: "https://example.invalid/mcp", transport: "streamable-http" as const, enabled: true }
    await source(project.path, { mcp: { browser: { enabled: false }, computer: { enabled: false } } })
    const config = await Config.snapshotForProject(project.path, {
      browser: { enabled: true }, computer: { enabled: true }, mcp: { browser, computer },
    })
    expect(config).toMatchObject({
      browser: { enabled: true }, computer: { enabled: true },
      mcp: { browser: { ...browser, enabled: false }, computer: { ...computer, enabled: false } },
    })
  })

  test("legacy built-ins fill only missing native switches for packaged and source projects", async () => {
    await using project = await memoryProject()
    const mcp = {
      browser: { type: "local", command: ["C:\\OpenCorvus\\opencorvus.exe", "mcp", "browser"], enabled: false },
      computer: { type: "local", command: ["/opt/bun", "/repo/src/mcp/computer/stdio.ts"], enabled: false },
    }
    await source(project.path, { browser: { mode: "isolated" }, computer: { agent_cursor: false }, mcp })
    expect(await Config.snapshotForProject(project.path)).toMatchObject({
      browser: { enabled: false, mode: "isolated" }, computer: { enabled: false, agent_cursor: false },
    })
    await source(project.path, { browser: { enabled: true }, computer: { enabled: true }, mcp })
    expect(await Config.snapshotForProject(project.path)).toMatchObject({
      browser: { enabled: true }, computer: { enabled: true },
    })
  })

  test("a sparse project browser declaration inherits full-access until explicitly restricted", async () => {
    await fs.writeFile(globalFile, JSON.stringify({ ...baseline, security_preset: "full-access", browser: { headless: true } }))
    Config.global.reset()
    await using project = await memoryDirectory()
    await source(project.path, { browser: { mode: "isolated" } })
    await Instance.provide({ directory: project.path, fn: async () => {
      const host = new class extends BrowserRuntimeHost {
        override async request() {
          return { session_id: "bs_project", tab_id: "tab_1", url: "http://127.0.0.1/" }
        }
      }()
      const service = new BrowserUseService(host)
      const open = () => service.session("owner", BrowserSessionParamsSchema.parse({ action: "open", url: "http://127.0.0.1/" }))
      try {
        expect((await Config.get()).browser).toEqual({ mode: "isolated", headless: true })
        expect((await open()).metadata.browser).toMatchObject({ mode: "isolated", url: "http://127.0.0.1/" })
        await Config.updateProjectPatch({ browser: { allow_private_network: false } })
        await expect(open()).rejects.toMatchObject({ code: "BROWSER_SSRF_BLOCKED" })
      } finally {
        await host.dispose()
      }
    } })
  })

  test("clearing a migrated switch on the first edit restores the global value", async () => {
    await fs.writeFile(globalFile, JSON.stringify({ ...baseline, browser: { enabled: true }, computer: { enabled: true } }))
    Config.global.reset()
    await using project = await memoryProject()
    const service = { type: "local" as const, command: ["vendor", "serve"], enabled: false }
    const legacy = {
      browser: { enabled: false },
      computer: { type: "local", command: ["opencorvus", "mcp", "computer"], enabled: false },
      reports: service,
    }
    const file = await source(project.path, "// Project settings\n" + JSON.stringify({ mcp: legacy }))
    await Instance.provide({ directory: project.path, fn: async () => {
      expect(await Config.getProject()).toMatchObject({ browser: { enabled: false }, computer: { enabled: false } })
      await Config.updateProjectPatch({ browser: { enabled: null } })
      const written = await fs.readFile(file, "utf8")
      expect(written).toContain("// Project settings")
      const parsed = await ConfigPaths.parseText(written, file) as Config.Source
      expect(parsed.mcp).toEqual({ reports: service })
      expect(parsed.computer).toEqual({ enabled: false })
      expect(await Config.snapshotForProject(project.path)).toMatchObject({
        browser: { enabled: true }, computer: { enabled: false },
      })
      await Config.updateProjectPatch({ computer: { enabled: null } })
      expect(await Config.snapshotForProject(project.path)).toMatchObject({
        browser: { enabled: true }, computer: { enabled: true },
      })
    } })
  })

  test("legacy MCP assignments preserve per-assistant native denials across project writes", async () => {
    await using project = await memoryProject()
    await source(project.path, {
      agent: { chat: { permission: "allow" }, work: { permission: { "*": "allow", read: "deny" } } },
      primary_assistant_capabilities: {
        chat: { mcp_servers: { disabled: ["browser"] } },
        work: { mcp_servers: { policy: "explicit", enabled: ["browser"], disabled: ["computer"] } },
      },
    })
    const actions = async (config: Config.Info, id: "chat" | "work") => {
      const agent = await PrimaryAssistantRegistry.get(id, { config })
      return ["browser_observe", "computer_observe", "read"].map(
        (tool) => CapabilityRules.evaluate(tool, "*", agent.permission).action,
      )
    }
    await Instance.provide({ directory: project.path, fn: async () => {
      const before = await Config.get()
      expect(await actions(before, "chat")).toEqual(["deny", "allow", "allow"])
      expect(await actions(before, "work")).toEqual(["allow", "deny", "deny"])
      await Config.updateProjectPatch({ username: "native-tools" })
      const after = await Config.snapshotForProject(project.path)
      expect(after.primary_assistant_capabilities?.work?.mcp_servers).toEqual({ policy: "explicit", enabled: [], disabled: [] })
      expect(await actions(after, "chat")).toEqual(["deny", "allow", "allow"])
      expect(await actions(after, "work")).toEqual(["allow", "deny", "deny"])
    } })
  })

  test("an MCP assignment with outer whitespace reports its source instead of changing the service identity", async () => {
    await using project = await memoryProject()
    await source(project.path, {
      primary_assistant_capabilities: { work: { mcp_server_refs: [" review-tools "] } },
    })
    const error = await invalid(Config.snapshotForProject(project.path))
    expect(error.issues).toMatchObject([{
      code: "custom", path: ["primary_assistant_capabilities", "work", "mcp_server_refs", 0],
      message: "An MCP assignment requires a connection name without leading or trailing whitespace.",
    }])
  })

  test("partial nested objects preserve the actual inherited question, memory and terminal values", async () => {
    await using project = await memoryProject()
    await source(project.path, {
      experimental: { openTelemetry: true, memory: { enabled: true } },
      terminal: { profiles: { public: { label: "Project public" } } },
    })
    const config = await Config.snapshotForProject(project.path)
    expect(config.experimental).toEqual({
      ...baseline.experimental,
      openTelemetry: true,
      memory: { ...inheritedMemory, enabled: true },
    })
    expect(config.terminal?.profiles?.public).toEqual({ ...baseline.terminal.profiles.public, label: "Project public" })
    expect(selected(config)).toEqual({ profile: "base", mode: "ask" })
  })

  test("a source relation is checked with its actual inherited memory limit", async () => {
    await using project = await memoryProject()
    await source(project.path, { experimental: { memory: { organizer_input_token_budget: 12000 } } })
    const config = await Config.snapshotForProject(project.path)
    expect(config.experimental?.memory).toEqual({
      ...inheritedMemory,
      organizer_input_token_budget: 12000,
    })
  })

  test("explicit defaults, false, zero and empty argument arrays remain authored values", async () => {
    await using project = await memoryProject()
    await source(project.path, {
      prompt_profile: { active: "dynamic" },
      permission_mode: "full_access",
      compaction: { tail_turns: 0, auto: false },
      terminal: { profiles: { public: { args: [] } } },
    })
    const config = await Config.snapshotForProject(project.path)
    expect(selected(config)).toEqual({ profile: "dynamic", mode: "full_access" })
    expect(config.compaction).toEqual({ tail_turns: 0, auto: false })
    expect(config.terminal?.profiles?.public).toEqual({ ...baseline.terminal.profiles.public, args: [] })
  })

  test("source values normalize explicit leaves while getProject keeps the declared shape", async () => {
    await using project = await memoryProject()
    const file = await source(project.path, {
      network: { proxy: { url: "  http://127.0.0.1:9999  " } },
      experimental: { memory: { organizer_input_token_budget: 12000 } },
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(await Config.getProject()).toEqual({
          network: { proxy: { url: "http://127.0.0.1:9999" } },
          experimental: { memory: { organizer_input_token_budget: 12000 } },
        })
        expect((await Config.get()).network?.proxy?.url).toBe("http://127.0.0.1:9999")
        expect(JSON.parse(await fs.readFile(file, "utf8")).network.proxy.url).toBe("  http://127.0.0.1:9999  ")
      },
    })
  })

  for (const [name, value, issue] of [
    ["unknown field", { mistyped_setting: true }, { code: "unrecognized_keys", path: [] }],
    ["wrong permission type", { permission_mode: true }, { code: "invalid_value", path: ["permission_mode"] }],
    [
      "invalid effective memory relation",
      { experimental: { memory: { organizer_input_token_budget: 12000, document_token_limit: 10000 } } },
      { code: "custom", path: ["experimental", "memory", "organizer_input_token_budget"] },
    ],
  ] as const) {
    test(`${name} produces the canonical typed source error`, async () => {
      await using project = await memoryProject()
      const file = await source(project.path, value)
      const error = await invalid(Config.snapshotForProject(project.path))
      expect(error.path).toBe(file)
      expect(error.issues).toEqual([expect.objectContaining(issue)])
    })
  }

  test("project atomic writer reads only authored values and publishes a valid cumulative candidate", async () => {
    await using project = await memoryProject()
    await source(project.path, { username: "before" })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        let writable: unknown
        await Config.updateProjectPatchAtomic((current) => {
          writable = current
          return { username: "after", experimental: { memory: { organizer_input_token_budget: 12000 } } }
        })
        expect(writable).toEqual({ username: "before" })
        expect(await Config.getProject()).toEqual({
          $schema: "https://opencorvus.ai/config.json",
          username: "after",
          experimental: { memory: { organizer_input_token_budget: 12000 } },
        })
        expect(selected(await Config.get())).toEqual({ profile: "base", mode: "ask" })
        expect((await Config.get()).experimental?.memory?.organizer_input_token_budget).toBe(12000)
        expect(await Config.snapshotForProject(project.path)).toEqual(await Config.get())
      },
    })
  }, 60_000)

  test("the public project PATCH handler retains inheritance and null restores a global field", async () => {
    await using project = await memoryProject()
    await source(project.path, {})
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const app = new Hono().route("/config", ConfigRoutes())
        app.onError(serverErrorResponse)
        for (const [patch, expected] of [
          [{ username: "public-config" }, { profile: "base", mode: "ask" }],
          [
            { prompt_profile: { active: "dynamic" }, permission_mode: "full_access" },
            { profile: "dynamic", mode: "full_access" },
          ],
          [
            { prompt_profile: null, permission_mode: null },
            { profile: "base", mode: "ask" },
          ],
        ] as const) {
          const response = await app.request("/config", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          })
          const body = await response.json()
          expect(response.status, JSON.stringify(body)).toBe(200)
          expect(selected(body)).toEqual(expected)
        }
        expect(await Config.getProject()).toEqual({
          $schema: "https://opencorvus.ai/config.json",
          username: "public-config",
        })
      },
    })
  }, 60_000)

  test("global atomic callbacks separate effective defaults from the actual writable source", async () => {
    await fs.writeFile(globalFile, "{}")
    Config.global.reset()
    let callback: unknown
    await Config.updateGlobalPatchAtomic((effective, writable) => {
      callback = { effective, writable }
      return { username: "first-public-setting" }
    })
    expect(callback).toEqual({ effective: Config.Info.parse({}), writable: {} })
    expect(await Config.getGlobal()).toEqual(
      Config.Info.parse({ $schema: "https://opencorvus.ai/config.json", username: "first-public-setting" }),
    )
    expect(JSON.parse(await fs.readFile(globalFile, "utf8"))).toEqual({
      $schema: "https://opencorvus.ai/config.json",
      username: "first-public-setting",
    })
  }, 60_000)

  test("global null deletion preserves schema defaults and the sparse writable source", async () => {
    await fs.writeFile(globalFile, "{}")
    Config.global.reset()
    const config = await Config.updateGlobalPatch({ prompt_profile: null, permission_mode: null })
    expect(config).toEqual(Config.Info.parse({}))
    expect(JSON.parse(await fs.readFile(globalFile, "utf8"))).toEqual({})
    await Config.updateGlobalPatch({ prompt_profile: { active: "base" }, permission_mode: "ask" })
    const cleared = await Config.updateGlobalPatch({ prompt_profile: null, permission_mode: null })
    expect(cleared).toEqual(Config.Info.parse({ $schema: "https://opencorvus.ai/config.json" }))
    expect(JSON.parse(await fs.readFile(globalFile, "utf8"))).toEqual({ $schema: "https://opencorvus.ai/config.json" })
  }, 60_000)

  test("live inline configuration follows replacement, relative references and removal", async () => {
    await using project = await memoryDirectory()
    const raw = JSON.stringify({ username: "saved", permission_mode: "ask" })
    const file = await source(project.path, raw)
    const reference = path.join(project.path, "public.txt")
    await fs.writeFile(reference, "first")
    delete process.env.OPENCORVUS_CONFIG_CONTENT
    await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      const read = async () => {
        const { username, permission_mode } = await Config.get()
        return [username, permission_mode]
      }
      const values = [await read()]
      process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({ username: "{file:public.txt}", permission_mode: "full_access" })
      values.push(await read())
      await fs.writeFile(reference, "later")
      values.push(await read())
      expect((await Config.snapshotForProject(project.path)).username).toBe("later")
      process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({ username: "explicit" })
      values.push(await read())
      delete process.env.OPENCORVUS_CONFIG_CONTENT
      values.push(await read())
      expect(values).toEqual([
        ["saved", "ask"], ["first", "full_access"], ["later", "full_access"], ["explicit", "ask"], ["saved", "ask"],
      ])
      process.env.OPENCORVUS_CONFIG_CONTENT = "{"
      await expect(Config.get()).rejects.toMatchObject({ name: "ConfigJsonError", data: { path: "OPENCORVUS_CONFIG_CONTENT" } })
      process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({ username: "repaired" })
      expect(await read()).toEqual(["repaired", "ask"])
      expect(await fs.readFile(file, "utf8")).toBe(raw)
    } })
  })

  test("inline and explicit resource-directory layers merge only their declared nested leaves", async () => {
    await using project = await memoryProject()
    await source(project.path, { username: "project-public" })
    const extra = path.join(project.path, "owned-config-resources")
    await fs.mkdir(extra)
    await fs.writeFile(
      path.join(extra, ConfigPaths.CANONICAL_FILE_NAME),
      JSON.stringify({ experimental: { openTelemetry: true } }),
    )
    process.env.OPENCORVUS_CONFIG_DIR = extra
    process.env.OPENCORVUS_CONFIG_CONTENT = JSON.stringify({
      experimental: { memory: { organizer_input_token_budget: 12000 } },
    })
    const config = await Config.snapshotForProject(project.path)
    expect(selected(config)).toEqual({ profile: "base", mode: "ask" })
    expect(config.experimental).toEqual({
      ...baseline.experimental,
      openTelemetry: true,
      memory: { ...inheritedMemory, organizer_input_token_budget: 12000 },
    })
  })

  test("configured extension arrays keep their additive order and ordinary arrays remain replaceable", async () => {
    await fs.writeFile(
      globalFile,
      JSON.stringify({ ...baseline, instructions: ["global-public.md", "shared-public.md"] }),
    )
    await using project = await memoryProject()
    await source(project.path, {
      instructions: ["shared-public.md", "project-public.md"],
      terminal: { profiles: { public: { args: ["-NoLogo"] } } },
    })
    const config = await Config.snapshotForProject(project.path)
    expect(config.instructions).toEqual(["global-public.md", "shared-public.md", "project-public.md"])
    expect(config.terminal?.profiles?.public?.args).toEqual(["-NoLogo"])
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect((await Config.getProject()).instructions).toEqual(["shared-public.md", "project-public.md"])
        let writable: unknown
        await Config.updateProjectPatchAtomic((current) => {
          writable = current.instructions
          return { username: "array-source" }
        })
        expect(writable).toEqual(["shared-public.md", "project-public.md"])
        expect((await Config.getProject()).instructions).toEqual(["shared-public.md", "project-public.md"])
        expect((await Config.get()).instructions).toEqual(["global-public.md", "shared-public.md", "project-public.md"])
      },
    })
  })

  test("Skill path installation, policy update and removal preserve the canonical source contract", async () => {
    await using project = await memoryProject()
    const skillPath = path.join(project.path, "public-skill")
    await fs.mkdir(skillPath)
    await fs.writeFile(
      path.join(skillPath, "SKILL.md"),
      "---\nname: layer-public\ndescription: Public configuration contract\n---\n\nPublic text.\n",
    )
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        expect(await SkillManager.install({ kind: "path", value: skillPath, policy: "allow" })).toEqual({
          source: skillPath,
          kind: "path",
        })
        expect((await Config.getGlobal()).skills?.paths).toEqual([skillPath])
        expect((await Config.getGlobal()).skill_policy).toEqual({ "layer-public": "allow" })
        expect(await SkillManager.setPolicy({ name: "layer-public", action: "deny" })).toBe(true)
        expect((await Config.getGlobal()).skill_policy).toEqual({ "layer-public": "deny" })
        expect(await SkillManager.remove({ source: skillPath, kind: "path" })).toBe(true)
        expect((await Config.getGlobal()).skills).toEqual({ paths: [], urls: [] })
        expect(selected(await Config.getGlobal())).toEqual({ profile: "base", mode: "ask" })
      },
    })
  }, 60_000)

  test("Provider removal consumes the actual sparse project source and publishes its committed result", async () => {
    await using project = await memoryProject()
    await source(project.path, {
      disabled_providers: ["public-unconfigured"],
      provider: { "public-unconfigured": { name: "Public config", options: { timeout: false } } },
      agent: { chat: { description: "Public source", model: "public-unconfigured/public-model" } },
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const writable = await Config.getProject()
        expect(writable.provider).toEqual({
          "public-unconfigured": { name: "Public config", options: { timeout: false } },
        })
        expect(writable.agent).toEqual({
          chat: { description: "Public source", model: "public-unconfigured/public-model" },
        })
        expect(await removeProvider({ providerID: "public-unconfigured", scope: "project" })).toEqual({
          providerID: "public-unconfigured",
          scope: "project",
          status: "committed",
          config: "committed",
          removedReferences: [["agent", "chat", "model"]],
          credential: "absent",
          residue: [],
        })
        expect(await Config.getProject()).toEqual({
          $schema: "https://opencorvus.ai/config.json",
          provider: {},
          agent: { chat: { description: "Public source" } },
        })
        expect(selected(await Config.get())).toEqual({ profile: "base", mode: "ask" })
      },
    })
  }, 60_000)

  test("two projects preserve their separate authored overrides over one global source", async () => {
    await using first = await memoryProject("config-layer-first")
    await using second = await memoryProject("config-layer-second")
    await source(first.path, { username: "first" })
    await source(second.path, { prompt_profile: { active: "dynamic" }, permission_mode: "full_access" })
    expect(selected(await Config.snapshotForProject(first.path))).toEqual({ profile: "base", mode: "ask" })
    expect(selected(await Config.snapshotForProject(second.path))).toEqual({ profile: "dynamic", mode: "full_access" })
  })

  test("inherited Ask mode becomes a real request and an explicit allow_once result", async () => {
    await using project = await memoryProject()
    await source(project.path, { username: "permission-public" })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Inherited public policy" })
        let resolveAsked!: (request: PermissionAuthority.Request) => void
        const asked = new Promise<PermissionAuthority.Request>((resolve) => {
          resolveAsked = resolve
        })
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => resolveAsked(properties))
        const execution = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_config_layer_public",
            toolCallID: "call_config_layer_public",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://example.test/public" },
          },
          async () => "public-result",
        )
        try {
          const first = await Promise.race([
            asked.then((request) => ({ kind: "asked" as const, request })),
            execution.then((output) => ({ kind: "completed" as const, output })),
          ])
          expect(first.kind).toBe("asked")
          if (first.kind !== "asked") throw new Error("Expected inherited Ask request")
          expect(first.request.mode).toBe("ask")
          await PermissionAuthority.reply({
            requestID: first.request.id,
            decision: "allow_once",
            actorID: "public-test-operator",
            autoReply: false,
          })
          expect(await execution).toBe("public-result")
          const policy = Database.use((db) =>
            db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, session.id)).get(),
          )!
          expect({ projectID: policy.project_id, mode: policy.mode }).toEqual({
            projectID: Instance.project.id,
            mode: "ask",
          })
        } finally {
          stop()
        }
      },
    })
  }, 60_000)
})
