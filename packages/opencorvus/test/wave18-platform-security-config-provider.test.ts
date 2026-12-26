import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { parse } from "jsonc-parser"
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js"
import { Auth } from "@/auth"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { BrowserRuntimeHost } from "@/browser-use/runtime-host"
import { BrowserRuntime } from "@/browser/runtime"
import { searchCapabilityCatalog } from "@/capability/catalog"
import { CodingCli } from "@/coding-cli"
import { ComputerUseService } from "@/computer-use/service"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { Flag } from "@/flag/flag"
import { ManagedWindowUnavailable, selectScreenshotWindow } from "@/computer-use/managed-window-screenshot"
import { DeclarativeHooks } from "@/hooks"
import { MissionSkillRuntime } from "@/mission-skill/runtime"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { ModelsDev } from "@/provider/models"
import { testProviderConnection } from "@/provider/operations"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { SkillManager } from "@/skill/manager"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import { visualQaBrowserGuidance } from "@/visual-qa/agent"
import { installMcpDependentSquad } from "./fixture/disabled-mcp-squad"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

function environment(values: Record<string, string>) {
  const original = Object.keys(values).map((name) => [name, process.env[name]] as const)
  Object.assign(process.env, values)
  return {
    [Symbol.dispose]() {
      for (const [name, value] of original) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    },
  }
}

async function source(directory: string, text: string) {
  const file = ConfigPaths.projectFile(directory)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
  return file
}

afterEach(async () => {
  await resetMemoryDatabase()
  await Provider.resetAll()
})

describe.serial("Wave 18 platform contracts", () => {
  test("Panel rejects foreign processes, including a matching product title and an unrelated overlay", () => {
    const window = {
      windowId: "40",
      pid: 8,
      title: "OpenCorvus",
      appName: "notes.exe",
      width: 800,
      height: 600,
      minimized: false,
      onScreen: true,
      zIndex: 12,
    }
    expect(() =>
      selectScreenshotWindow([window, { ...window, pid: 9, appName: "OpenCorvus" }], 8, "OpenCorvus"),
    ).toThrow(ManagedWindowUnavailable)
    expect(selectScreenshotWindow([{ ...window, appName: "opencorvus-overlay.exe" }], 8).windowId).toBe("40")
  })

  test("inspection and execution agree on complete, inherited and shorthand disabled MCP servers", async () => {
    await using project = await memoryProject()
    await installMcpDependentSquad(project.path)
    await Instance.provideProjectIdentity({
      directory: project.path,
      async fn() {
        const full = { type: "local" as const, command: ["sample-mcp"], enabled: false as const }
        const overlay = { enabled: false as const }
        await source(project.path, JSON.stringify({ mcp: { sample_ext: overlay } }))
        const inherited = await Config.snapshotForProject(project.path, {
          mcp: { sample_ext: { ...full, enabled: true } },
        })
        expect(inherited.mcp?.sample_ext).toEqual(full)
        for (const server of [full, inherited.mcp!.sample_ext!, overlay]) {
          const config = Config.Info.parse({ prompt_profile: { active: "mcp-dependent" }, mcp: { sample_ext: server } })
          const context = { config, projectDirectory: project.path }
          const inspection = await PromptProfileResolver.resolveSkillProjection({ ...context, defaultSkills: [] })
          expect(inspection.disabledDefaultMcpServers).toEqual(["sample_ext"])
          await expect(
            PromptProfileResolver.resolveWorkerTurnProjection({ ...context, agentID: "mcp-worker" }),
          ).rejects.toThrow("default MCP server default/mcp/sample_ext, which configuration has disabled")
        }
      },
    })
  })

  test("JSONC migration moves raw references and retires settings without rewriting neighboring fields", async () => {
    await using project = await memoryProject()
    using env = environment({ WAVE18_REF: "grill-me" })
    await writeFile(path.join(project.path, "ref.txt"), "another-skill")
    const file = await source(
      project.path,
      `{
      "autoupdate": "notify",
      "experimental": { "disable_paste_summary": true, "primary_tools": ["read"], "auto_question": false },
      "primary_assistant_capabilities": { "work": {
        "skill_refs": [ /* references */ "{env:WAVE18_REF}", "{file:../ref.txt}" ],
        "mcp_server_refs": []
      } },
      "small_model": "previous/tiny"
    }`,
    )
    const config = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
    expect(config.primary_assistant_capabilities?.work?.skills?.enabled).toEqual(["grill-me", "another-skill"])
    const stored = await readFile(file, "utf8")
    expect(stored).toContain('/* references */ "{env:WAVE18_REF}", "{file:../ref.txt}"')
    expect(parse(stored)).toEqual({
      small_model: "previous/tiny",
      experimental: { auto_question: false },
      primary_assistant_capabilities: {
        work: {
          skills: { policy: "explicit", enabled: ["{env:WAVE18_REF}", "{file:../ref.txt}"] },
          mcp_servers: { policy: "explicit" },
        },
      },
    })
  })

  test("bad historical reference types reach desktop operations with the authored path", async () => {
    await using project = await memoryProject()
    const original = JSON.stringify({ primary_assistant_capabilities: { work: { skill_refs: 42 } } })
    const file = await source(project.path, original)
    const result = Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => new ComputerUseService().session("wave18", { action: "status" }),
    })
    await expect(result).rejects.toMatchObject({
      name: "ConfigInvalidError",
      data: {
        path: file,
        issues: [expect.objectContaining({ path: ["primary_assistant_capabilities", "work", "skill_refs"] })],
      },
    })
    expect(await readFile(file, "utf8")).toBe(original)
  })

  test("invalid hooks leave a valid fail-closed entry active in the main config and the runtime loader", async () => {
    await using project = await memoryProject()
    const valid = { command: "review", fail_closed: true }
    const hooks = { Stop: [{ type: "command" }], PreToolUse: [{ command: "" }, valid] }
    await source(project.path, JSON.stringify({ hooks }))
    await Instance.provideProjectIdentity({
      directory: project.path,
      async fn() {
        expect((await Config.get()).hooks?.PreToolUse).toEqual([valid])
        const result = await DeclarativeHooks.loadHooksForDirectory(undefined, "PreToolUse", hooks)
        expect(result.entries).toEqual([{ source: "config.hooks", entry: valid }])
      },
    })
  })

  test("Mission Skill grants and search return the exact permission and dependency failures", async () => {
    await using project = await memoryProject()
    const skill = path.join(project.path, ".opencorvus", "mission-skills", "needs-tool")
    await mkdir(skill, { recursive: true })
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: needs-tool\ndescription: Needs a tool\nrequired_tools: [wave18_missing]\n---\nRun the task.",
    )
    await Instance.provide({
      directory: project.path,
      async fn() {
        const mission = await ensureMissionSession({
          missionID: "wave18-eligibility",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        const config = await Config.get()
        const permission = [{ permission: "skill", pattern: "general", action: "deny" as const }]
        const runtime = { options: {}, tools: AgentToolPool.assignment("mission"), permission }
        const grants = await MissionSkillRuntime.harnessGrants({
          agentID: "mission",
          sessionKind: "mission",
          runtime,
          config,
        })
        expect(
          grants.grants.filter((grant) => grant.ref.kind === "mission_skill").map((grant) => grant.access),
        ).toEqual(["discover", "discover"])
        const { snapshot, caller } = await RuntimeCapabilityCatalog.snapshot({
          config,
          sessionID: mission.id,
          agentID: "mission",
          executionToolIDs: ["mission_skill"],
          permission,
          harnessGrants: grants,
        })
        expect(searchCapabilityCatalog(snapshot, caller, { kinds: ["mission_skill"] })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              availability: "denied",
              next_owner: { kind: "unavailable", reason: "permission_denied" },
            }),
            expect.objectContaining({
              availability: "unavailable",
              next_owner: { kind: "unavailable", reason: "missing_required_tool" },
            }),
          ]),
        )
      },
    })
  })

  test("Visual QA guidance names only the current screenshot producer and the available evidence action", () => {
    expect(visualQaBrowserGuidance(new Set())).toEqual([
      "Record missing named interaction evidence as a review limitation.",
    ])
    expect(visualQaBrowserGuidance(new Set(["browser_observe", "browser_preview_capture_interaction_state"]))).toEqual([
      "Use `browser_observe` for direct page observations. These screenshots alone are immediate observations.",
      expect.stringContaining("`browser_preview_capture_interaction_state`"),
    ])
  })

  test("catalog failures, disabled providers, unprojected targets and credentials have separate diagnostics", async () => {
    await using dir = await memoryDirectory()
    const catalog = await ModelsDev.get()
    using env = environment({ OPENCORVUS_MODELS_PATH: path.join(dir.path, "models.json") })
    const scope = { global: true, config: async () => Config.Info.parse({}) }
    await expect(Provider.refreshModels(Config.Info.parse({}))).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("is unreadable"),
    })
    expect((await testProviderConnection("wave", "one", scope)).body.code).toBe("catalog_unreadable")
    const model = Object.values(catalog.kilo!.models)[0]!
    const write = (name: string) =>
      writeFile(
        ModelsDev.catalogPath(),
        JSON.stringify({
          kilo: catalog.kilo,
          opencorvus: catalog.opencorvus,
          wave: {
            id: "wave",
            name,
            env: ["WAVE18_MISSING"],
            api: "https://example.invalid",
            models: { one: { ...model, id: "one" } },
          },
        }),
      )
    await write("First")
    expect((await Provider.catalogGlobal(Config.Info.parse({}))).database.wave?.name).toBe("First")
    await write("Second")
    expect((await ModelsDev.get()).wave?.name).toBe("Second")
    expect((await Provider.catalogGlobal(Config.Info.parse({}))).database.wave?.name).toBe("Second")
    expect((await testProviderConnection("wave", "missing", scope)).body.code).toBe("model_not_projected")
    expect((await testProviderConnection("wave", "one", scope)).body.code).toBe("credentials_missing")
    const disabled = { ...scope, config: async () => Config.Info.parse({ disabled_providers: ["wave"] }) }
    expect((await testProviderConnection("wave", "one", disabled)).body.code).toBe("provider_disabled")
  })

  test("organization binding is local to its validated manifest", async () => {
    await using project = await memoryProject()
    using env = environment({ WAVE18_ORG: "host" })
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({
          config: { username: "{env:WAVE18_ORG}" },
        }),
    })
    const origin = server.url.origin
    try {
      await Auth.set(origin, { type: "wellknown", key: "WAVE18_ORG", token: "organization-fixture" })
      const config = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Config.get() })
      expect([config.username, process.env.WAVE18_ORG]).toEqual(["organization-fixture", "host"])
    } finally {
      server.stop(true)
      await Auth.remove(origin)
    }
  })

  test("an explicit long-context tier bills input at the exact 200000 and 200001 boundary", async () => {
    const provider = (await ModelsDev.get()).kilo!
    const id = Object.keys(provider.models)[0]!
    const catalog = await Provider.catalogGlobal(Config.Info.parse({
      provider: {
        kilo: {
          models: {
            [id]: {
              cost: {
                input: 1,
                output: 2,
                context_over_200k: { input: 3, output: 4, cache_read: 0.5, cache_write: 1 },
              },
            },
          },
        },
      },
    }))
    const model = catalog.database.kilo!.models[id]!
    const bill = (n: number) =>
      Session.getUsage({
        model,
        usage: {
          inputTokens: n,
          inputTokenDetails: { noCacheTokens: n, cacheReadTokens: 0, cacheWriteTokens: 0 },
          outputTokens: 0,
          outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
          totalTokens: n,
          raw: undefined,
        },
      })
    expect(model.cost.experimentalOver200K).toMatchObject({
      input: 3,
      output: 4,
      cache: { read: 0.5, write: 1 },
      cacheReadAvailable: true,
      cacheWriteAvailable: true,
    })
    expect([bill(200_000).cost, bill(200_001).cost]).toEqual([0.2, 0.600003])
  })

  test("Skill import rejects actual expansion beyond a forged ZIP directory size", async () => {
    await using project = await memoryProject()
    const archive = new ZipWriter(new Uint8ArrayWriter())
    await archive.add("SKILL.md", new Uint8ArrayReader(new Uint8Array(4 * 1024 * 1024 + 1)))
    const bytes = Buffer.from(await archive.close())
    const central = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]))
    bytes.writeUInt32LE(1, central + 24)
    bytes.writeUInt32LE(1, bytes.readUInt32LE(central + 42) + 22)
    await Instance.provideProjectIdentity({
      directory: project.path,
      async fn() {
        await expect(SkillManager.importFile({ archiveBase64: bytes.toString("base64") })).rejects.toThrow(
          "Skill archive/SKILL.md exceeds 4194304 actual bytes",
        )
      },
    })
  })

  test("a damaged coding CLI reports its own issue and leaves Codex resolvable", async () => {
    using env = environment({
      OPENCORVUS_CODING_CLI_CLAUDE_CODE_BIN: path.join(process.cwd(), "missing-wave18-cli"),
      OPENCORVUS_CODING_CLI_CODEX_BIN: process.execPath,
    })
    expect(CodingCli.resolve("codex").command).toBe(process.execPath)
    const result = await CodingCli.list()
    expect(result.profiles).toContainEqual({ id: "codex", label: "Codex", icon: "codex" })
    expect(result.issues).toContainEqual({ id: "claude-code", message: expect.stringContaining("does not exist") })
  })

  test("Claude flags keep other ecosystems independently selectable", () => {
    using env = environment({ OPENCORVUS_DISABLE_CLAUDE_CODE: "1", OPENCORVUS_DISABLE_EXTERNAL_SKILLS: "0" })
    expect([
      Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT,
      Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_SKILLS,
      Flag.OPENCORVUS_DISABLE_EXTERNAL_SKILLS,
    ]).toEqual([true, true, false])
  })

  test("a real Node worker built from the development dependency graph answers a protocol ping", async () => {
    const host = new BrowserRuntimeHost()
    try {
      const reply = await host.request("wave18-worker", "ping")
      expect(reply).toEqual({ ok: true, pid: expect.any(Number) })
      expect(Number(reply.pid)).toBeGreaterThan(0)
    } finally {
      await host.dispose()
    }
  })

  test("credential provenance follows the selected key across unrelated overrides and saved auth", async () => {
    using env = environment({ WAVE18_SOURCE: "source-fixture" })
    const id = "wave18-credential"
    const configured = { name: "Custom name", env: ["WAVE18_SOURCE"], models: {} }
    const config = Config.Info.parse({ provider: { [id]: configured } })
    const sources = async (input: Config.Info) => (await Provider.catalogGlobal(input)).credentialSources[id]
    expect(await sources(config)).toEqual({ kind: "process_env", envVar: "WAVE18_SOURCE" })
    try {
      await Auth.set(id, { type: "api", key: "saved-fixture" })
      expect(await sources(config)).toEqual({ kind: "saved_auth" })
      expect(await sources(Config.Info.parse({ provider: { [id]: { ...configured, options: { apiKey: "config-fixture" } } } }))).toEqual({
        kind: "provider_config",
      })
    } finally {
      await Auth.remove(id)
    }
  })

  test("Skill import enforces the shared total across individually bounded entries", async () => {
    await using project = await memoryProject()
    const archive = new ZipWriter(new Uint8ArrayWriter())
    const block = new Uint8Array(4 * 1024 * 1024)
    for (let i = 0; i < 4; i++) await archive.add(`part-${i}`, new Uint8ArrayReader(block))
    await archive.add("SKILL.md", new Uint8ArrayReader(new Uint8Array(1)))
    const archiveBase64 = Buffer.from(await archive.close()).toString("base64")
    await Instance.provideProjectIdentity({
      directory: project.path,
      async fn() {
        await expect(SkillManager.importFile({ archiveBase64 })).rejects.toThrow(
          "Skill archive exceeds 16777216 declared unpacked bytes",
        )
      },
    })
  })

  test("sidecar owns signals and combines shared Chromium arguments with viewport overrides", () => {
    const options = BrowserRuntime.launchOptions({
      executablePath: "chromium",
      headless: true,
      args: ["--window-size=800,600"],
    })
    expect(options).toMatchObject({
      handleSIGHUP: false,
      handleSIGINT: false,
      handleSIGTERM: false,
      args: expect.arrayContaining(["--disable-remote-fonts", "--window-size=800,600"]),
    })
  })
})
