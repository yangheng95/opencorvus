import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Auth } from "@/auth"
import { Global } from "@/global"
import { GlobalBus } from "@/bus/global"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { ProviderAuth } from "@/provider/auth"
import { ProviderDiscovery } from "@/provider/discovery"
import { filesystemProbe, loadCodexCachedModels } from "@/provider/discovery/static"
import { removalPatch, removeProvider } from "@/provider/removal"
import { ModelsDev } from "@/provider/models"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { managedGitRepository } from "@/skill/manager"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Server } from "@/server/server"
import { BAD_REQUEST_SCHEMA } from "@/server/error"
import { readTaskArtifactBytes, readTaskArtifact } from "@/artifact-catalog"
import { listTaskArtifactSnapshots } from "@/task-artifact/store"
import { createTask, publishResources } from "./fixture/conversation-artifact"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request as projectRequest } from "./fixture/openapi"

const prefs = path.join(Global.Path.data, "provider-discovery-state.json")

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
  for (const file of [
    prefs,
    Config.globalConfigFile(),
    path.join(Global.Path.data, "auth.json"),
    path.join(Global.Path.data, "provider-activations.json"),
  ]) {
    await fs.rm(file, { force: true })
  }
  Config.global.reset()
  await Provider.resetAll()
})

async function peer(source: string, ...args: string[]) {
  const root = Global.Path.root
  if (!process.env.OPENCORVUS_TEST_PROCESS_ROOT || !root.startsWith(process.env.OPENCORVUS_TEST_PROCESS_ROOT))
    throw new Error("Expected isolated backend root")
  const check = `import {Global as Runtime} from "./src/global"
    if (Runtime.Path.root !== ${JSON.stringify(root)}) throw new Error("Peer backend must share the test root")
  `
  const child = Bun.spawn([process.execPath, "-e", check + source, ...args], {
    env: { ...process.env, OPENCORVUS_HOME: root, OPENCORVUS_MODELS_PATH: ModelsDev.catalogPath() },
    cwd: path.join(import.meta.dir, ".."),
    stdout: "ignore",
    stderr: "pipe",
  })
  const errors = await new Response(child.stderr).text()
  if (await child.exited) throw new Error(errors)
}

const probe = (home: string): ProviderDiscovery.ProbeContext => ({
  home,
  platform: "linux",
  processEnv: {},
  which: () => undefined,
  fetch: Object.assign(async () => new Response("offline", { status: 503 }), { preconnect: fetch.preconnect }),
  readRegistryEnv: async () => ({}),
})

test("P1-01 P1-06 activation pins the inspected material and exposes durable partial commits to a fresh backend", async () => {
  await using project = await memoryDirectory()
  const settings = path.join(project.path, ".claude", "settings.json")
  await fs.mkdir(path.dirname(settings))
  const rotate = () =>
    fs.writeFile(
      settings,
      JSON.stringify({ env: { ANTHROPIC_API_KEY: crypto.randomUUID(), ANTHROPIC_BASE_URL: "http://127.0.0.1:9876" } }),
    )
  await rotate()
  const input = { scope: "global" as const, probe: probe(project.path) }
  const scan = async () =>
    (await ProviderDiscovery.scanForConfirmation(input)).items.find((item) => item.providerID === "anthropic")!
  const first = await scan()
  if (first.action.kind !== "activate") throw new Error("Expected an activation")
  await rotate()
  await expect(ProviderDiscovery.activate({ ...input, targetID: first.action.targetID })).rejects.toMatchObject({
    name: "ProviderDiscoveryStaleSelectionError",
  })
  const current = await scan()
  let operationID: string
  {
    using _cut = spyOn(Auth, "setIfGeneration").mockRejectedValueOnce(new Error("interrupted after provider config"))
    const interrupted = await ProviderDiscovery.activate({
      ...input,
      targetID: "cli:claude:api",
      expectedFingerprint: current.fingerprint,
    })
    operationID = interrupted.receipt.operationID
    expect(interrupted.receipt).toMatchObject({ status: "partial", committed: ["config"], attempting: "credential" })
    expect((await Config.getGlobal()).provider?.anthropic?.options?.baseURL).toBe("http://127.0.0.1:9876/v1")
  }
  const refreshed = await scan()
  expect(refreshed).toMatchObject({ status: "activatable", fingerprint: current.fingerprint })
  const result = await ProviderDiscovery.activate({
    ...input,
    targetID: "cli:claude:api",
    expectedFingerprint: refreshed.fingerprint,
    invalidate: async () => {
      throw new Error("interrupted projection")
    },
  })
  expect(result.receipt).toMatchObject({
    operationID,
    status: "partial",
    committed: ["config", "credential"],
    attempting: "projection",
    fingerprint: current.fingerprint,
  })
  expect((await Auth.inspect("anthropic"))?.generation).toEqual(result.receipt.operationID)
  await peer(
    `import {openActivations} from "./src/provider/discovery/state"
    const receipt=(await openActivations()).find(item=>item.receipt.operationID===process.argv[1])?.receipt
    if(receipt?.status!=="partial") throw new Error("Expected persisted interruption")`,
    result.receipt.operationID,
  )
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      for (const catalog of [await Provider.catalog(), await Provider.catalogGlobal(await Config.getGlobal())]) {
        expect(catalog.providers.anthropic?.options.baseURL).toBe("http://127.0.0.1:9876/v1")
      }
    },
  })
}, 90000)

test("P1-02 P1-03 removal reports the five active model locations and preserves restrictive policy and historical data", async () => {
  for (const [id, enabled] of [
    ["a", ["b", "c"]],
    ["b", ["a", "c"]],
    ["c", ["a", "b"]],
    ["other", ["a", "b", "c"]],
  ] as const) {
    expect(removalPatch({ enabled_providers: ["a", "b", "c"] }, id).patch.enabled_providers).toEqual([...enabled])
  }
  await fs.mkdir(Global.Path.config, { recursive: true })
  const model = "owner/model"
  await fs.writeFile(
    Config.globalConfigFile(),
    JSON.stringify({
      enabled_providers: ["owner"],
      model,
      small_model: model,
      agent: { chat: { model, description: "kept" } },
      runtime_templates: { build: { model, steps: 3 } },
      expert_squads: { base: { agents: { "base-developer": { runtime: { model, steps: 2 } } } } },
      command: { run: { model, template: "run" } },
    }),
  )
  const receipt = await removeProvider({ providerID: "owner", scope: "global" })
  expect(receipt.removedReferences.map((p) => p.join("."))).toEqual([
    "model",
    "agent.chat.model",
    "runtime_templates.build.model",
    "expert_squads.base.agents.base-developer.runtime.model",
    "command.run.model",
  ])
  const config = await Config.getGlobal()
  expect(config).toMatchObject({
    enabled_providers: [],
    small_model: model,
    command: { run: { template: "run" } },
    runtime_templates: { build: { steps: 3 } },
  })
  expect(Object.keys((await Provider.catalogGlobal(config)).providers)).toEqual([])
}, 60000)

test("P1-04 a warm project observes peer well-known credentials through ordinary reads", async () => {
  await using dir = await memoryDirectory()
  const host = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ config: { disabled_providers: ["wave31-remote"] } }),
  })
  try {
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        await Config.get()
        await peer(
          `import {Auth} from "./src/auth"; await Auth.set(process.argv[1],{type:"wellknown",key:"WAVE31_LOCAL",token:crypto.randomUUID()})`,
          host.url.origin,
        )
        expect((await Config.get()).disabled_providers).toEqual(["wave31-remote"])
      },
    })
  } finally {
    await host.stop(true)
  }
}, 60000)

test("P1-05 project language uses a single authority generation for model and SDK selection", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const config = Config.Info.parse({
        enabled_providers: ["owned"],
        provider: {
          owned: {
            name: "Owned",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:9999/v1",
            options: { apiKey: crypto.randomUUID() },
            models: { selected: {} },
          },
        },
      })
      const model = await Provider.getModel("owned", "selected", { config })
      using reads = spyOn(Auth, "snapshotWithIssues")
      const language = await Provider.getLanguage(model, { config })
      expect(language).toMatchObject({ modelId: "selected" })
      expect(reads.mock.calls.length).toBe(1)
    },
  })
}, 60000)

test("P1-07 P2-04 P2-05 only observed Codex metadata is eligible and stale catalog writers get a conflict", async () => {
  await using dir = await memoryDirectory()
  await fs.writeFile(
    path.join(dir.path, "models_cache.json"),
    JSON.stringify({
      fetched_at: "2026-12-01",
      models: [
        { slug: "gpt-6.2-incomplete", display_name: "incomplete" },
        {
          slug: "gpt-6.2-test",
          display_name: "Observed",
          release_date: "2026-09-21",
          tool_call: false,
          temperature: true,
          context_window: 123456,
          max_output_tokens: 8421,
          input_modalities: ["text"],
          output_modalities: ["text"],
          supported_reasoning_levels: [],
        },
      ],
    }),
  )
  const seeds = await loadCodexCachedModels(dir.path)
  expect(seeds).toEqual({
    "gpt-6.2-test": {
      id: "gpt-6.2-test",
      name: "Observed",
      release_date: "2026-09-21",
      tool_call: false,
      temperature: true,
      reasoning: false,
      attachment: false,
      limit: { context: 123456, output: 8421 },
      modalities: { input: ["text"], output: ["text"] },
      options: {},
    },
  })
  const original = await fs.readFile(ModelsDev.catalogPath())
  const catalog = JSON.parse(original.toString())
  catalog.openai.models.outer = seeds["gpt-6.2-test"]
  expect(() => ModelsDev.validateExplicitCatalog(catalog)).toThrow("openai.models.outer.id")
  const revision = ModelsDev.revision()
  try {
    await ModelsDev.mergeMissingProviderModels("openai", seeds, revision)
    await expect(ModelsDev.replaceProviderModels("openai", {}, revision)).rejects.toThrow("revision changed")
    expect((await ModelsDev.get()).openai!.models["gpt-6.2-test"]).toEqual(seeds["gpt-6.2-test"]!)
  } finally {
    await fs.writeFile(ModelsDev.catalogPath(), original)
    ModelsDev.Data.reset()
  }
}, 60000)

test("P1-01 P1-06 P1-07 Codex confirmation covers catalog material and records the seed commit before a credential failure", async () => {
  await using dir = await memoryDirectory()
  const codex = path.join(dir.path, ".codex")
  await fs.mkdir(codex)
  await fs.writeFile(
    path.join(codex, "auth.json"),
    JSON.stringify({
      tokens: {
        access_token: crypto.randomUUID(),
        refresh_token: crypto.randomUUID(),
        account_id: crypto.randomUUID(),
      },
    }),
  )
  const original = await fs.readFile(ModelsDev.catalogPath())
  const seed = (name: string) =>
    fs.writeFile(
      path.join(codex, "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "gpt-6.2-seed",
            display_name: name,
            release_date: "2026-10-01",
            tool_call: false,
            temperature: true,
            context_window: 180000,
            max_output_tokens: 16000,
            input_modalities: ["text"],
            output_modalities: ["text"],
            supported_reasoning_levels: [],
          },
        ],
      }),
    )
  try {
    const input = { scope: "global" as const, probe: probe(dir.path), targetID: "cli:codex:oauth" }
    await seed("initial")
    const report = await ProviderDiscovery.scan(input)
    const initial = report.items.find((item) => item.providerID === "openai")!
    await seed("revised")
    await expect(
      ProviderDiscovery.activate({ ...input, expectedFingerprint: initial.fingerprint }),
    ).rejects.toMatchObject({ name: "ProviderDiscoveryStaleSelectionError" })
    const updated = (await ProviderDiscovery.scan(input)).items.find((item) => item.providerID === "openai")!
    using _cut = spyOn(Auth, "setIfGeneration").mockRejectedValueOnce(new Error("interrupted after seed"))
    const outcome = await ProviderDiscovery.activate({ ...input, expectedFingerprint: updated.fingerprint })
    expect(outcome.receipt).toMatchObject({ status: "partial", committed: ["catalog"], attempting: "credential" })
    expect((await ModelsDev.get()).openai!.models["gpt-6.2-seed"]!.name).toBe("revised")
  } finally {
    await fs.writeFile(ModelsDev.catalogPath(), original)
    ModelsDev.Data.reset()
  }
}, 60000)

test("P2-01 P2-02 P2-03 probes return by deadline, report method issues and retain invalid preferences", async () => {
  await using dir = await memoryDirectory()
  const timed = await filesystemProbe(() => new Promise<string>(() => {}), 15)
  expect(timed ?? "deadline").toBe("deadline")
  using _methods = spyOn(ProviderAuth, "methods").mockRejectedValue(new Error("method projection interrupted"))
  const report = await ProviderDiscovery.scan({ scope: "global", probe: probe(dir.path) })
  expect(report.issues).toContainEqual({ phase: "auth.methods", message: "method projection interrupted" })
  const invalid = { version: 1, dismissed: { record: "unreadable timestamp" } }
  await fs.writeFile(prefs, JSON.stringify(invalid))
  await expect(ProviderDiscovery.dismiss({ fingerprints: ["next"] })).rejects.toBeInstanceOf(z.ZodError)
  expect(JSON.parse(await fs.readFile(prefs, "utf8"))).toEqual(invalid)
}, 60000)

test("P2-06 P2-07 P2-08 strict authored schema, timeout minimum and canonical retired field migration", async () => {
  for (const input of [{ skills: { path: ["wrong"] } }, { watcher: { extra: true } }]) {
    const parsed = Config.Info.safeParse(input)
    expect(parsed.error?.issues[0]).toMatchObject({ code: "unrecognized_keys", path: [Object.keys(input)[0]] })
  }
  expect(Config.Provider.safeParse({ options: { timeout: 299999 } }).error?.issues[0]?.path).toEqual([
    "options",
    "timeout",
  ])
  expect(Config.Provider.parse({ options: { timeout: 300000 } }).options?.timeout).toBe(300000)
  expect(Provider.resolveFetchInactivityMs("ordinary", 1)).toBe(300000)
  await fs.mkdir(Global.Path.config, { recursive: true })
  await fs.writeFile(Config.globalConfigFile(), JSON.stringify({ autoupdate: "notify", username: "retained" }))
  expect((await Config.getGlobal()).username).toBe("retained")
  expect(JSON.parse(await fs.readFile(Config.globalConfigFile(), "utf8"))).toEqual({ username: "retained" })
})

test("P1-08 P1-09 peer installation refreshes all inventories and uninstall resumes from a durable intent", async () => {
  await using project = await memoryProject("wave31-squad-uninstall")
  const projectDirectory = project.path
  const projectID = await Instance.provide({ directory: projectDirectory, fn: () => Instance.project.id })
  const id = "frontend-replica"
  const input = { projectDirectory, projectID, installationScope: "project" as const, id }
  const observe = async () => ({
    available: (await ExpertSquadRegistry.discoverAvailable(projectDirectory)).items.map((item) => item.id),
    count: (await PromptProfileResolver.settingsInventory(projectDirectory)).installation_count,
    scopes: (await ExpertSquadPackageManager.payloadMarketPage({ projectDirectory, query: id })).entries.find(
      (item) => item.id === id,
    )?.installationScopes,
  })
  const before = await observe()
  await peer(
    `import {ExpertSquadPackageManager as manager} from "./src/expert-squad/manager"
    await manager.installPayloadPackage({projectDirectory:process.argv[1],installationScope:"project",id:"frontend-replica"})`,
    projectDirectory,
  )
  expect(await observe()).toEqual({ available: [id], count: before.count + 1, scopes: ["project"] })
  await expect(
    ExpertSquadPackageManager.uninstallPackage({
      ...input,
      beforeRemove: async () => {
        throw new Error("interrupted migration")
      },
    }),
  ).rejects.toThrow("interrupted migration")
  const session = await Instance.provide({
    directory: projectDirectory,
    fn: async () => {
      await Config.updateProjectPatch({ prompt_profile: { active: id } })
      return Session.create({ kind: "root", metadata: { configOverlay: { prompt_profile: { active: id } } } })
    },
  })
  const response = await Server.App().request("/expert-squad/uninstall", {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencorvus-directory": projectDirectory },
    body: JSON.stringify({ id, installationScope: "project", replacementID: "base" }),
  })
  expect(await response.json()).toMatchObject({
    id,
    installationScope: "project",
    replacedReferences: { sessions: 1, projects: 1, global: 0 },
  })
  await Instance.provide({
    directory: projectDirectory,
    fn: async () => {
      expect((await Session.get(session.id)).metadata?.configOverlay).toMatchObject({
        prompt_profile: { active: "base" },
      })
    },
  })
  expect(await observe()).toEqual(before)
}, 120000)

test("P1-09 root keyset pagination stays stable across an overlay update", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const ids: string[] = []
      for (let i = 0; i < 258; i++) ids.push((await Session.create({ kind: "root", title: "root " + i })).id)
      const read: string[] = []
      for (const item of Session.rootSessionsByID()) {
        read.push(item.id)
        if (read.length === 256)
          await Session.mergeConfigOverlay({ sessionID: item.id, patch: { prompt_profile: { active: "base" } } })
      }
      expect(read).toEqual(ids.sort())
    },
  })
}, 120000)

test("P1-10 canonical Skill repository identities preserve the distinct path components", () => {
  const left = managedGitRepository("team-tools/report")
  const right = managedGitRepository("https://github.com/team/tools-report.git")
  expect(managedGitRepository("https://GitHub.com/team-tools/report.git")).toEqual(left)
  expect(new Set([left.target, right.target]).size).toBe(2)
  expect([left.source, right.source]).toEqual([
    "https://github.com/team-tools/report.git",
    "https://github.com/team/tools-report.git",
  ])
})

test("P1-11 scheduler prompt keeps optional collaboration and independent occurrence identity together", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const config = Config.Info.parse({ prompt_profile: { active: "base" }, mcp: {} })
      const capability = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory: dir.path, config })
      const prompt = await PromptProfileResolver.composeResolvedAgentPrompt({
        base: "scheduler",
        projectDirectory: dir.path,
        taskID: Identifier.ascending("task"),
        capability,
      })
      expect(prompt).toContain("Choose, combine, change, or ignore the references")
      expect(prompt).toContain("Repeated capability use creates independent dispatches")
      expect(prompt).toContain("Terminal evidence belongs to the exact declared node occurrence")
    },
  })
}, 60000)

async function request(url: string, method: string, body: unknown) {
  const response = await Server.App().request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const reply = z.looseObject({
    id: z.string().optional(), revisionId: z.string().optional(),
    document: z.looseObject({ tokenLimit: z.number() }).optional(),
    note: z.looseObject({ id: z.string() }).optional(),
  })
  return { status: response.status, body: reply.parse(await response.json()) }
}

test("P2-09 F-170 global, project and channel reconciliation failures return typed, redacted 409 receipts", async () => {
  await using project = await memoryProject("committed-config-receipts")
  const spec = await Server.openapi()
  const conflict = operation(spec, "global.config.update").value.responses?.[409] as {
    content: Record<string, { schema: { anyOf: { properties: { name: { const: string }; data: unknown } }[] } }>
  }
  const branches = conflict.content["application/json"].schema.anyOf.map((branch) => branch.properties)
  expect(branches.map((branch) => branch.name.const).sort()).toEqual([
    "ConfigJsonError", "GlobalConfigCommittedReconcileError", "NonCanonicalConfigFileError",
  ])
  const committed = branches.find((branch) => branch.name.const === "GlobalConfigCommittedReconcileError")
  expect(committed?.data).toMatchObject({
    type: "object",
    required: ["committed", "config", "message", "failures"],
    properties: {
      committed: { const: true },
      config: { $ref: "#/components/schemas/Config" },
      message: { type: "string" },
      failures: { type: "array", items: { type: "string" } },
    },
  })

  await Instance.provide({ directory: project.path, fn: () => Config.get() })
  const fail = (event: { directory?: string; payload: { type?: string } }) => {
    if (event.directory === project.path && event.payload.type === Config.Event.ProjectChanged.type)
      throw new Error("failed settlement")
  }
  GlobalBus.on("event", fail)
  try {
    const result = await request("/global/config", "PATCH", {
      username: "committed",
      provider: { receipts: { options: { apiKey: crypto.randomUUID() } } },
    })
    const redacted = { receipts: { options: { apiKey: "<redacted>" } } }
    expect(JSON.parse(await fs.readFile(Config.globalConfigFile(), "utf8")).username).toBe("committed")
    conforms(spec, "global.config.update", result)
    expect(result).toMatchObject({
      status: 409,
      body: {
        name: "GlobalConfigCommittedReconcileError",
        data: {
          committed: true,
          config: { username: "committed", provider: redacted },
          message: expect.stringContaining("Global configuration committed"),
          failures: [expect.stringContaining("Project configuration committed")],
        },
      },
    })
    const update = await projectRequest(project.path, "PATCH", "/config", { username: "project-committed" })
    const restart = await projectRequest(project.path, "POST", "/channel/runtime/restart")
    for (const [id, actual] of [["config.update", update], ["channel.runtime.restart", restart]] as const) {
      expect(actual.status, id).toBe(409)
      conforms(spec, id, actual)
      expect(actual.body).toMatchObject({
        name: "ProjectConfigCommittedReconcileError",
        data: {
          committed: true,
          config: { username: "project-committed", provider: redacted },
          message: expect.stringContaining("Project configuration committed"),
          failures: ["1 global bus listener(s) failed"],
        },
      })
    }
  } finally {
    GlobalBus.off("event", fail)
    await Instance.provide({ directory: project.path, fn: () => Config.getForProjectRuntime() })
  }
}, 90000)

test("P2-10 inherited global execution mode errors satisfy the common validation response", async () => {
  const created = await request("/global/automations", "POST", {
    name: "wave31",
    target: { scope: "global" },
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
    prompt: "check",
  })
  expect(created.status).toBe(201)
  const result = await request("/global/automations/" + created.body.id, "PATCH", {
    expectedRevisionId: created.body.revisionId,
    executionMode: "worktree",
  })
  const message = "Global automation requires local execution mode"
  expect(result.status).toBe(400)
  expect(BAD_REQUEST_SCHEMA.parse(result.body)).toEqual({
    success: false,
    data: { message: "Request validation failed" },
    error: [{ message, path: ["executionMode"], code: "custom" }],
  })
}, 60000)

test("P2-11 global notes and personal preference reads honor the configured 100 token budget", async () => {
  await Config.updateGlobalPatch({ experimental: { memory: { global_token_limit: 100 } } })
  expect(GlobalUserMemory.read({ tokenLimit: 100 }).tokenLimit).toBe(100)
  const add = await request("/global/user-memory/notes", "POST", { content: "Use metric units." })
  if (!add.body.document || !add.body.note) throw new Error("Expected note and memory document")
  expect(add.body.document.tokenLimit).toBe(100)
  const removed = await Server.App().request("/global/user-memory/notes/" + add.body.note.id, { method: "DELETE" })
  expect(await removed.json()).toMatchObject({ document: { tokenLimit: 100 } })
}, 60000)

test("P2-12 P2-13 task transcript paging, event limits, manifest projection and verified resource windows", async () => {
  await using project = await memoryDirectory()
  const { taskID, scope } = await createTask(project.path, "wave31 transcript")
  const authority = { projectID: scope.projectID, projectDirectory: project.path, taskID }
  const bytes = Buffer.from("x".repeat(65535) + "测试🙂" + "y".repeat(80000))
  const publication = await publishResources(scope, [{ path: "report.txt", mediaType: "text/plain", bytes }])
  const ref = publication.artifacts[0]!
  const locator = { source: "task_artifact_resource" as const, ref }
  const read = { locator, byte_offset: 65535, max_bytes: 8 }
  const page = await readTaskArtifactBytes({ authority, read })
  expect(Buffer.from(page.bytes)).toEqual(bytes.subarray(65535, 65543))
  expect(page).toMatchObject({ byteStart: 65535, byteEnd: 65543, totalBytes: bytes.length, sha256: ref.sha256 })
  expect((await readTaskArtifact({ authority, read })).chunk).toMatchObject({
    text: "测试",
    next_offset: 65541,
    total_bytes: bytes.length,
  })
  expect((await listTaskArtifactSnapshots(authority)).map((item) => item.identity)).toEqual([publication.snapshot])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const now = Date.now()
      for (let i = 0; i < 3; i++)
        await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: scope.sessionID,
          role: "user",
          author: "user",
          agent: "assistant",
          time: { created: now + i },
          model: { providerID: "openai", modelID: "gpt-5.5" },
        })
      const res = await Server.App().request("/task/" + taskID + "/transcript?limit=2", {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toHaveLength(2)
      expect(() => ProtocolStore.listTaskEventsAfter(taskID, 0, { limit: 0 })).toThrow("Invalid task event page size")
      expect(ProtocolStore.taskExecutionEvents(taskID, { from: now, before: now + 3 }, null)).toEqual({
        events: [],
        nextEventSequence: null,
      })
    },
  })
}, 90000)
