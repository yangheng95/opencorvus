import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { GlobalBus, type GlobalEvent } from "@/bus/global"
import { CapabilityRules } from "@/capability/rules"
import { Command } from "@/command"
import { NativeCuaComputerBackend } from "@/computer-use/backend"
import { ComputerUseConfigSchema } from "@/computer-use/protocol"
import { ComputerUseService } from "@/computer-use/service"
import { Config } from "@/config/config"
import { deduplicatePlugins, getPluginName, loadPlugin } from "@/config/plugins"
import { EngineArtifactTable } from "@/engine/engine.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { recordFactCheckReview } from "@/fact-check/persist"
import { FactCheckReviewArtifactSchema, FactCheckReviewSchema } from "@/fact-check/schema"
import { createFactCheckOutputTools } from "@/fact-check/tools"
import { Format } from "@/format"
import * as Formatter from "@/format/formatter"
import {
  RenderedSkeletonPreviewArtifactSchema,
  VisualValidationEvidenceListDescription,
  VisualValidationEvidenceSchema,
} from "@/frontend-design/design-evidence"
import { createFrontendComparison, inspectVisualEvidence } from "@/frontend-design/output/evidence"
import { sharp } from "@/frontend-design/output/model"
import { Identifier } from "@/id/id"
import * as scripts from "@/lsp/typescript-service"
import { MCP } from "@/mcp"
import { AzureAuthPlugin } from "@/plugin/azure"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { renderCapabilityBoundGuidance } from "@/prompt/capability-guidance"
import {
  CHAT_INTERACTIVE_ARTIFACT_GUIDANCE,
  WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
} from "@/prompt/fragments/interactive-artifact-guidance"
import { Session } from "@/session"
import { SessionInitializer } from "@/session/initialize"
import { SessionPrompt } from "@/session/prompt/execution"
import { Database, eq } from "@/storage/db"
import { materializeTaskArtifactResource, materializedArtifactFilename } from "@/task-artifact/materialization"
import { publishEngineArtifactResources } from "@/task-artifact/store"
import { WEBPAGE_EVIDENCE_DEFAULT_HOST_TOOL_IDS } from "@/tool/non-base-tool-ids"
import { PublishInteractiveArtifactTool } from "@/tool/publish-interactive-artifact"
import { Filesystem } from "@/util/filesystem"
import { officePreviewFilename } from "@/work-artifact/office/validation"
import { WorkspaceLifecycle } from "@/workspace/lifecycle"
import { Workspace } from "@/workspace/workspace"
import { WorkspaceTable } from "@/workspace/workspace.sql"
import { Worktree } from "@/worktree"
import { WorktreeReadiness } from "@/worktree/readiness"
import { copyFixtureGit } from "./fixture/fixture"
import {
  controlledProviderDefinition,
  startControlledStreamingProvider,
  writeControlledProject,
} from "./fixture/controlled-streaming-provider"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const baseConfig: Config.Info = { permission_mode: "ask", prompt_profile: { active: "base" } }

async function withProject(run: (directory: string) => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: () => run(project.path) })
}

test("F-16 and F-219 bind presentation instructions to projected capabilities and map provenance", async () => {
  const description = (await PublishInteractiveArtifactTool.init()).description
  expect(description).toContain("inline GeoJSON only")
  expect(description).toContain("application-managed external basemap")
  expect(description).toContain("Never supply remote styles, tiles, scripts, or data")
  for (const agentID of ["chat", "work", "frontend-research"] as const) {
    const tools =
      agentID === "frontend-research"
        ? AgentToolPool.runtimeTemplateAssignment(agentID)
        : AgentToolPool.assignment(agentID)
    const permanentToolIDs = [...AgentToolPool.visibleToolIDs(tools)]
    const text = renderCapabilityBoundGuidance({ agentID, permanentToolIDs })
    expect(text).toContain("call `publish_interactive_artifact` directly")
    const projected = text.split("\n").filter((line) => line.includes(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE))
    expect(projected.length).toBe(agentID === "work" ? 1 : 0)
  }
  const deferred = renderCapabilityBoundGuidance({
    agentID: "chat",
    permanentToolIDs: ["capability_search"],
    deferredToolIDs: ["publish_interactive_artifact"],
  })
  expect(deferred).toContain(CHAT_INTERACTIVE_ARTIFACT_GUIDANCE)
  expect(
    renderCapabilityBoundGuidance({
      agentID: "work",
      permanentToolIDs: ["capability_search"],
      deferredToolIDs: ["work_artifact_deliver"],
    }),
  ).toContain(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE)
})

test("F-16 streamed Chat and Work requests carry the guidance for their delivered tool surface", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const model = { providerID: "audit-provider", modelID: "chosen" }
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        for (const agent of ["chat", "work"]) {
          const { id: sessionID } = await Session.create({ kind: "assistant", title: agent })
          try {
            await SessionPrompt.prompt({
              sessionID,
              agent,
              author: "user",
              model,
              parts: [{ type: "text", text: "Describe the report." }],
            })
          } finally {
            await SessionPrompt.release(sessionID, project.path)
          }
        }
        const projections = provider.promptRequests().map(({ body }) => {
          const { messages, tools, stream } = body as {
            messages: { role: string; content: string }[]
            tools: { function: { name: string; description: string } }[]
            stream: boolean
          }
          const system = messages
            .filter((message) => message.role === "system")
            .map((message) => message.content)
            .join("\n")
          return {
            stream,
            delivery: system.includes(WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE),
            publish: system.includes("publish_interactive_artifact"),
            search: tools.some((tool) => tool.function.name === "capability_search"),
            deferredDelivery: system
              .split("\n")
              .some(
                (line) =>
                  line.startsWith("Reveal ") &&
                  line.includes("work_artifact_deliver") &&
                  line.includes("capability_search"),
              ),
          }
        })
        expect(projections).toEqual([
          { stream: true, delivery: false, publish: true, search: true, deferredDelivery: false },
          { stream: true, delivery: true, publish: true, search: true, deferredDelivery: true },
        ])
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test("F-26 all primary roles use one native profile and ordered user rules", async () => {
  for (const id of PrimaryAssistantRegistry.ids) {
    const base = await PrimaryAssistantRegistry.get(id, { config: baseConfig })
    expect(base.permission).toEqual([
      ...CapabilityRules.fromConfig("allow"),
      ...(id === "mission" ? CapabilityRules.fromConfig({ mission_state: "allow", wait: "allow" }) : []),
      ...WEBPAGE_EVIDENCE_DEFAULT_HOST_TOOL_IDS.map((permission) => ({
        permission,
        action: "deny" as const,
        pattern: "*",
      })),
    ])
    for (const key of ["read", "webfetch", "question", "panel", "bash", "custom_tool"]) {
      expect(CapabilityRules.evaluate(key, "example", base.permission).action).toBe("allow")
    }
    const configured = await PrimaryAssistantRegistry.get(id, {
      config: { ...baseConfig, agent: { [id]: { permission: { "*": "deny", read: { "*.md": "allow" } } } } },
    })
    expect(
      ["a.md", "a.ts"].map((file) => CapabilityRules.evaluate("read", file, configured.permission).action),
    ).toEqual(["allow", "deny"])
  }
})

async function establishTask() {
  const projectID = Instance.project.id
  const projectDirectory = Instance.directory
  await copyFixtureGit(projectDirectory, "unborn")
  const taskID = Identifier.ascending("task")
  const title = "Capability contract"
  const rootSession = Session.prepareRootNext({
    kind: "root",
    title,
    directory: projectDirectory,
    metadata: { configOverlay: { prompt_profile: { active: "audit" } } },
  })
  const now = Date.now()
  const packageDigest = "a".repeat(64)
  persistEstablishedTask({
    projectID,
    taskID,
    rootSession,
    now,
    title,
    request: title,
    productPillar: "work",
    priority: "normal",
    source: "test",
    metadata: {},
    packageRevision: {
      scope: "built_in",
      projectID: null,
      namespace: "test",
      id: "audit",
      version: "2026.12.28.1",
      packageDigest,
    },
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID,
      rootDirectory: projectDirectory,
      packageRevisionSHA256: packageDigest,
      timeCreated: now,
    }),
  })
  return { projectID, projectDirectory, taskID }
}

test(
  "F-110 failed evidence acquisition follows ordered verdict rules through recording and persistence",
  () =>
    withProject(async () => {
      const { taskID } = await establishTask()
      const prompt = RuntimeTemplateRegistry.get("fact-check").corePromptSeed
      expect(prompt).toContain('why_unresolved="tool_failed"')
      expect(prompt).toContain("Apply the verdict rules below in order")
      for (const [total, severity, verdict] of [
        [0, undefined, "clean"],
        [1, "material", "needs_orchestrator_action"],
        [3, "blocking", "needs_orchestrator_action"],
        [3, "minor", "inconclusive"],
        [1, "minor", "minor_corrections"],
      ] as const) {
        const tools = createFactCheckOutputTools()
        const record = tools.materializeExact("record_fact_check_review")!
        const scope = {
          target_session_id: Identifier.ascending("session"),
          target_agent: "analyst",
          target_message_id: Identifier.ascending("message"),
          target_message_content_hash: "a".repeat(64),
          items_total: total,
          items_inspected: severity ? 1 : 0,
        }
        const review = FactCheckReviewSchema.parse({
          scope,
          verified: [],
          corrected: [],
          overall_verdict: verdict,
          unresolved: severity
            ? [{ claim: "The report covers every region", severity, why_unresolved: "tool_failed" }]
            : [],
        })
        const result = await record.execute!(review, {
          toolCallId: "record",
          messages: [],
          context: {},
          abortSignal: new AbortController().signal,
        })
        expect(result).toContain("verdict=" + verdict)
        const id = recordFactCheckReview({
          taskID,
          targetSessionID: scope.target_session_id,
          targetAgent: scope.target_agent,
          targetMessageID: scope.target_message_id,
          targetMessageContentHash: scope.target_message_content_hash,
          invokedByOrchestratorSessionID: Identifier.ascending("session"),
          factCheckSessionID: Identifier.ascending("session"),
          observedArtifactLocators: [],
          sourceArtifactLocators: [],
          review: tools.getCollector().review!,
        })
        const row = Database.use((db) =>
          db.select().from(EngineArtifactTable).where(eq(EngineArtifactTable.id, id)).get(),
        )
        expect(FactCheckReviewArtifactSchema.parse(row?.payload).review).toEqual(review)
      }
    }),
  60_000,
)

test("F-137 dedicated initialization uses the caller model, requires readable instructions and owns success", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  const model = { providerID: "audit-provider", modelID: "chosen" }
  try {
    await writeControlledProject(project.path, model, provider.apiURL)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const definition = controlledProviderDefinition(model.modelID, provider.apiURL)
        definition.models!.custom = { ...definition.models![model.modelID]! }
        await Config.updateProjectPatch({
          provider: { [model.providerID]: definition },
          command: { init: { template: "Custom command", model: "audit-provider/custom" } },
        })
        expect(await Command.get("init")).toMatchObject({ template: "Custom command", model: "audit-provider/custom" })
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Initialize" })
        const initialize = () =>
          SessionInitializer.initialize({ ...model, sessionID, messageID: Identifier.ascending("message") })
        try {
          await expect(initialize()).rejects.toThrow("readable, non-empty AGENTS.md")
          await fs.writeFile(path.join(Instance.worktree, "AGENTS.md"), "Use the project build commands.")
          const result = await initialize()
          expect(result.info).toMatchObject({ role: "assistant", modelID: "chosen", finish: "stop" })
          const initialized = Project.get(Instance.project.id)?.time.initialized
          expect(initialized).toBeGreaterThan(0)
          const requests = provider.promptRequests()
          expect(requests.map((request) => request.body)).toMatchObject([
            { model: "chosen", stream: true },
            { model: "chosen", stream: true },
          ])
          expect(JSON.stringify(requests[0].body)).toContain("Please analyze this codebase and create an AGENTS.md")
          const custom = await SessionPrompt.command({ sessionID, command: "init", arguments: "" })
          expect(custom.info).toMatchObject({ role: "assistant", modelID: "custom", finish: "stop" })
          expect(Project.get(Instance.project.id)?.time.initialized).toBe(initialized)
        } finally {
          await SessionPrompt.release(sessionID, project.path)
        }
      },
    })
  } finally {
    await provider.server.stop(true)
  }
}, 90_000)

test(
  "F-103 durable create recovery publishes one outcome per occurrence across retries",
  () =>
    withProject(async (directory) => {
      const projectID = Instance.project.id
      const projectGeneration = Instance.projectGeneration
      const events: GlobalEvent[] = []
      const listener = (event: GlobalEvent) => {
        if (event.payload.type === Workspace.Event.Failed.type || event.payload.type === Workspace.Event.Ready.type) {
          events.push(event)
        }
      }
      const prepare = async (name: string) => {
        const workspaceID = Identifier.ascending("workspace")
        const info = { name, directory: path.join(directory, name), branch: "opencorvus/" + name }
        const plan = { projectID, projectGeneration, primaryDirectory: directory, primaryBranch: "main", info }
        const occurrenceID = WorkspaceLifecycle.createOccurrenceID(projectID, workspaceID)
        WorkspaceLifecycle.acquireCreateAdmission({ projectID, projectGeneration, workspaceID, occurrenceID, plan })
        return WorkspaceLifecycle.recordCreate({ projectID, workspaceID, plan })
      }
      GlobalBus.on("event", listener)
      try {
        const retry = await prepare("retry")
        const { info } = retry.plan
        // Keep the real journal, admission, row transaction and bus. Isolate the physical Git operations.
        using create = spyOn(Worktree, "create").mockResolvedValue({ ...info, occurrenceID: "fixture" })
        using registered = spyOn(Worktree, "listRegisteredWorktrees").mockResolvedValue([
          { path: info.directory, branch: info.branch },
        ])
        using ready = spyOn(WorktreeReadiness, "isReady").mockResolvedValue(true)
        using sandbox = spyOn(Project, "exactSandboxAuthority").mockReturnValue({
          sandboxes: [info.directory],
          timeUpdated: Date.now(),
        })
        {
          using interruption = Workspace.TestHooks.installBeforeRowPublication(() => {
            throw new Error("interrupted")
          })
          await expect(Workspace.resume(retry)).rejects.toThrow("interrupted")
        }
        expect(await WorkspaceLifecycle.read(retry)).toMatchObject({ terminal: false })
        expect(await Workspace.recoverOpenLifecycles()).toMatchObject({ recovered: 1, failures: [] })
        expect(await Workspace.get(retry.workspaceID)).toMatchObject({ branch: info.branch })
        const conflict = await prepare("conflict")
        Database.use((db) =>
          db
            .insert(WorkspaceTable)
            .values({
              id: Identifier.ascending("workspace"),
              project_id: projectID,
              branch: conflict.plan.info.branch,
              config: { type: "worktree", directory: conflict.plan.info.directory },
            })
            .run(),
        )
        await expect(Workspace.resume(conflict)).rejects.toMatchObject({
          name: "WorkspaceLifecycleIdentityConflictError",
        })
        const interrupted = await prepare("rollback")
        await WorkspaceLifecycle.rollback(interrupted, "ownership changed")
        expect(await Workspace.recoverOpenLifecycles()).toMatchObject({ recovered: 1, failures: [] })
        expect(await Workspace.recoverOpenLifecycles()).toMatchObject({ recovered: 0, failures: [] })
        await expect(Workspace.resume(interrupted)).rejects.toMatchObject({ data: { message: "ownership changed" } })
        expect(
          events.map(({ directory, payload }) => [
            directory,
            payload.type,
            payload.properties.name ?? payload.occurrenceID,
          ]),
        ).toEqual([
          [directory, "workspace.ready", "retry"],
          [directory, "workspace.failed", conflict.occurrenceID],
          [directory, "workspace.failed", interrupted.occurrenceID],
        ])
      } finally {
        GlobalBus.off("event", listener)
      }
    }),
  60_000,
)

test(
  "F-131 concurrent readers refresh formatter availability and honor write policy changes",
  () =>
    withProject(async (directory) => {
      const executable = path.join(directory, "new-formatter")
      const disabled = Object.fromEntries(Object.values(Formatter).map((item) => [item.name, { disabled: true }]))
      const configure = (command: string[], auto: boolean) =>
        Config.updateProjectPatch({
          auto_format_on_write: auto,
          formatter: { ...disabled, audit: { command, extensions: [".audit"] } },
        })
      await configure([executable], false)
      const status = async () => (await Format.status()).find((item) => item.name === "audit")
      expect(await status()).toEqual({ name: "audit", extensions: [".audit"], enabled: false })
      await fs.writeFile(executable, "installed", { mode: 0o755 })
      const now = Date.now()
      {
        using clock = spyOn(Date, "now").mockReturnValue(now + 60_000)
        using probes = spyOn(Filesystem, "exists")
        const statuses = await Promise.all([status(), status(), status()])
        expect(probes.mock.calls.filter(([file]) => file === executable)).toHaveLength(1)
        expect(statuses.map((item) => item?.enabled)).toEqual([true, true, true])
      }
      const file = path.join(directory, "write.audit")
      const command = [
        process.execPath,
        "-e",
        'require("node:fs").writeFileSync(process.argv[1], "formatted")',
        "$FILE",
      ]
      const authority = { kind: "host" as const, cwd: directory }
      await fs.writeFile(file, "authored")
      await configure(command, false)
      expect(await Format.file(file, authority, { trigger: "tool_write" })).toBe(false)
      expect(await fs.readFile(file, "utf8")).toBe("authored")
      await configure(command, true)
      expect(await Format.file(file, authority, { trigger: "tool_write" })).toBe(true)
      expect(await fs.readFile(file, "utf8")).toBe("formatted")
    }),
  60_000,
)

test(
  "F-215 bounds derived names, preserving the logical reference and verified immutable cache identity",
  () =>
    withProject(async (directory) => {
      for (let length = 249; length <= 255; length++) {
        expect(officePreviewFilename("x".repeat(length - 5) + ".docx")).toBe("x".repeat(243) + "-preview.pdf")
      }
      expect(officePreviewFilename("📁".repeat(124) + ".xlsx")).toBe("📁".repeat(60) + "-preview.pdf")
      const authority = await establishTask()
      const root = ProjectRuntimePaths.taskRoot(directory, authority.taskID)
      await fs.mkdir(root, { recursive: true })
      const resourcePath = "report-" + "x".repeat(244) + ".txt"
      const files = await Promise.all(
        ["one", "two"].map(async (text) => {
          const sourcePath = path.join(root, text + ".txt")
          await fs.writeFile(sourcePath, text)
          return { sourcePath, resourcePath, mediaType: "text/plain" }
        }),
      )
      const { artifacts } = await publishEngineArtifactResources({
        ...authority,
        producer: { owner_kind: "core", component_id: "audit", operation_id: "publish" },
        files,
      })
      const paths: string[] = []
      for (const ref of artifacts) {
        expect(path.basename(ref.path)).toBe(resourcePath)
        const cached = await materializeTaskArtifactResource({ ...authority, ref })
        expect(await materializeTaskArtifactResource({ ...authority, ref })).toEqual(cached)
        expect(path.basename(cached.path)).toBe(ref.sha256 + "-report-" + "x".repeat(179) + ".txt")
        paths.push(await fs.readFile(cached.path, "utf8"))
        for (const length of [190, 191, 255]) {
          const name = materializedArtifactFilename(ref.sha256, "x".repeat(length - 4) + ".txt")
          expect(Buffer.byteLength(name)).toBe(255)
          expect(path.extname(name)).toBe(".txt")
        }
      }
      expect(paths).toEqual(["one", "two"])
    }),
  60_000,
)

function capabilityServer(name: string) {
  let reads = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 })
      const { id, method } = (await request.json()) as { id?: number; method: string }
      if (id === undefined) return new Response(null, { status: 202 })
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result })
      const fail = () => Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: name + " " + method } })
      switch (method) {
        case "initialize":
          return reply({
            protocolVersion: "2025-06-18",
            serverInfo: { name, version: "1" },
            capabilities: { resources: {}, prompts: {} },
          })
        case "prompts/list":
          return reply({ prompts: [{ name: "summary", description: name }] })
        case "prompts/get":
          return name === "partial"
            ? fail()
            : reply({
                messages: [{ role: "user", content: { type: "text", text: "Summarize the report" } }],
              })
        case "resources/list":
          if (++reads > 1 && name === "partial") return fail()
          return reply({ resources: [{ name, uri: "review://" + name + "/" + reads }] })
        default:
          return fail()
      }
    },
  })
  return {
    config: {
      type: "remote" as const,
      transport: "streamable-http" as const,
      url: server.url.href,
      oauth: false as const,
    },
    reads: () => reads,
    [Symbol.asyncDispose]: async () => {
      await server.stop(true)
    },
  }
}

test("F-216 and F-252 independent MCP servers retain command metadata and the last valid resource inventory", async () => {
  await using healthy = capabilityServer("healthy")
  await using partial = capabilityServer("partial")
  await withProject(async () => {
    await Config.updateProjectPatch({ mcp: { healthy: healthy.config, partial: partial.config } })
    const commands = (await Command.list())
      .filter((item) => item.source === "mcp")
      .sort((a, b) => a.name.localeCompare(b.name))
    expect(commands).toEqual([
      {
        name: "healthy:summary",
        description: "healthy",
        source: "mcp",
        hints: [],
        arguments: [],
        template: "Summarize the report",
      },
      { name: "partial:summary", description: "partial", source: "mcp", hints: [], arguments: [] },
    ])
    await MCP.resources()
    const resources = Object.values(await MCP.resources())
      .map((item) => item.uri)
      .sort()
    expect(partial.reads()).toBeGreaterThan(1)
    expect(resources).toEqual(["review://healthy/" + healthy.reads(), "review://partial/1"])
    expect(await MCP.status()).toMatchObject({ healthy: { status: "connected" }, partial: { status: "connected" } })
    await MCP.disconnect("partial")
    expect(await MCP.status()).toMatchObject({
      healthy: { status: "connected" },
      partial: { status: "disabled", reason: "manual_disconnect" },
    })
  })
}, 60_000)

test("F-233 module identity retains nested scripts and resolves URL, service and package precedence", async () => {
  await using project = await memoryDirectory()
  const modules: string[] = []
  const manifests: string[] = []
  for (const folder of ["alpha", "beta"]) {
    const root = path.join(project.path, "plugins", folder)
    await fs.mkdir(root, { recursive: true })
    const file = path.join(root, "index.ts")
    await fs.writeFile(file, "export default {}")
    modules.push(pathToFileURL(file).href)
    const manifest = path.join(root, "plugin.jsonc")
    await fs.writeFile(
      manifest,
      JSON.stringify({
        packageSpecifier: pathToFileURL(root).href,
        serviceID: "review",
        backendExport: "./index.ts",
        resources: [],
      }),
    )
    manifests.push(pathToFileURL(manifest).href)
  }
  expect(
    deduplicatePlugins(await loadPlugin(project.path))
      .filter((url) => getPluginName(url) === "index")
      .sort(),
  ).toEqual(modules)
  const equivalent = modules[0].replace("index.ts", process.platform === "win32" ? "%49NDEX.TS" : "%69ndex.ts")
  expect(deduplicatePlugins([...modules, equivalent, ...manifests, "@scope/pkg@1", "@scope/pkg@2"])).toEqual([
    modules[1],
    equivalent,
    manifests[1],
    "@scope/pkg@2",
  ])
})

test("F-237 attachment settings survive escalation, explicit conflicts are recoverable", async () => {
  class SessionBackend extends NativeCuaComputerBackend {
    override async startSession() {
      return { driverVersion: "contract" }
    }
    override async getSession() {}
    override async endSession() {}
  }
  const service = new ComputerUseService(new SessionBackend())
  const owner = Identifier.ascending("session")
  const options = { config: { ...baseConfig, computer: ComputerUseConfigSchema.parse({ enabled: true }) } }
  const invoke = (input: Parameters<typeof service.session>[1]) => service.session(owner, input, options)
  try {
    const attached = JSON.parse((await invoke({ action: "attach", capture_scope: "auto", agent_cursor: false })).output)
    expect(attached).toMatchObject({ configuredScope: "auto", effectiveScope: "window", agentCursor: false })
    const escalated = await invoke({ action: "escalate_desktop", reason: "no_window_target" })
    expect(JSON.parse(escalated.output)).toMatchObject({ configuredScope: "auto", effectiveScope: "desktop" })
    for (const conflict of [{ capture_scope: "window" as const }, { agent_cursor: true }, { session_id: "stale" }]) {
      await expect(invoke({ action: "attach", ...conflict })).rejects.toMatchObject({
        code: "COMPUTER_SESSION_IDENTITY_MISMATCH",
        details: { recoverable: true, sessionId: attached.sessionId },
      })
    }
    expect(JSON.parse((await invoke({ action: "attach" })).output)).toMatchObject({
      sessionId: attached.sessionId,
      configuredScope: "auto",
      effectiveScope: "desktop",
      agentCursor: false,
    })
    await invoke({ action: "destroy" })
    await invoke({ action: "attach", capture_scope: "window" })
    await expect(invoke({ action: "escalate_desktop", reason: "other" })).rejects.toMatchObject({
      code: "COMPUTER_DESKTOP_NOT_ESCALATED",
    })
  } finally {
    await service.disposeConversation(owner)
  }
})

test("F-257 document services resolve nested aliases and inherited settings independently", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  const config = path.join(root, "base.json")
  const setStrict = (strict: boolean) => fs.writeFile(config, JSON.stringify({ compilerOptions: { strict } }))
  await setStrict(true)
  const entry = async (folder: string, value: string) => {
    const dir = path.join(root, folder)
    await fs.mkdir(dir)
    await fs.writeFile(
      path.join(dir, folder === "one" ? "tsconfig.json" : "jsconfig.json"),
      JSON.stringify({
        extends: folder === "one" ? "../base.json" : undefined,
        compilerOptions: { paths: { "@value": ["./local.ts"] }, types: [] },
      }),
    )
    const file = path.join(dir, "entry.ts")
    await fs.writeFile(
      file,
      'import { local } from "@value"\nexport const result = local\nexport function f(x) { return x }',
    )
    await fs.writeFile(path.join(dir, "local.ts"), "export const local = " + value)
    return file
  }
  const first = await entry("one", "17")
  const second = await entry("two", '"two"')
  try {
    for (const [file, folder, value] of [
      [first, "one", "17"],
      [second, "two", '"two"'],
    ] as const) {
      expect(scripts.hover(root, file, 2, 15)).toMatchObject({ found: true, contents: expect.stringContaining(value) })
      expect(scripts.definition(root, file, 2, 24)).toMatchObject([{ path: folder + "/local.ts", line: 1 }])
      expect(scripts.references(root, file, 2, 24)).toContainEqual(
        expect.objectContaining({ path: folder + "/entry.ts", line: 2 }),
      )
    }
    const summary = await scripts.workspaceProblems(root, { paths: [first, second] })
    expect(summary.files.map((file) => [file.path, file.diagnostics.map((item) => item.code)])).toEqual([
      ["one/entry.ts", [7006]],
    ])
    await setStrict(false)
    const revised = 'import { local } from "@value"\nexport function f(x) { return x }\nconst check: string = local'
    expect(scripts.diagnostics(root, first, revised).map((item) => item.code)).toEqual([2322])
    const standalone = path.join(root, "standalone.ts")
    await fs.writeFile(standalone, "const n: number = 'text'")
    expect(scripts.diagnostics(root, standalone).map((item) => item.code)).toContain(2322)
    await fs.writeFile(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }))
    expect(scripts.hover(root, standalone, 1, 7)).toMatchObject({ found: true, contents: "const n: number" })
  } finally {
    scripts.disposeWorkspace(root)
  }
}, 60_000)

test("F-260 and F-270 independent matching PNG files require verified comparison evidence", async () => {
  await using project = await memoryDirectory()
  const root = project.path
  const viewport = { width: 480, height: 320, label: "desktop" }
  const entry = "visual-html-skeleton/index.html"
  const screenshot = "visual-html-skeleton/output.png"
  const source = "reference.png"
  await fs.mkdir(path.join(root, "visual-html-skeleton"))
  await fs.writeFile(path.join(root, entry), "<!doctype html><title>Evidence</title>")
  const generate = () => sharp({ create: { width: 480, height: 320, channels: 3, background: "#345678" } })
  const reference = await generate().png().toBuffer()
  const rendered = await generate().png().toBuffer()
  const comparison = await createFrontendComparison(
    { path: source, bytes: reference },
    { path: screenshot, bytes: rendered },
    viewport,
  )
  await fs.writeFile(path.join(root, source), reference)
  await fs.writeFile(path.join(root, screenshot), rendered)
  await fs.writeFile(path.join(root, comparison.path), comparison.bytes)
  const evidence = VisualValidationEvidenceSchema.parse({
    id: "comparison",
    kind: "reference_comparison",
    render_target: "visual-html-skeleton",
    rendered_entrypoint: entry,
    screenshot_artifact: screenshot,
    renderer: "task_scoped_backend_browser",
    viewport,
    capture_mode: "viewport",
    screenshot_sha256: comparison.manifest.rendered.sha256,
    review_status: "reviewed_no_blocking_debt",
    review_summary: "Uniform background",
    source_reference_artifact: source,
    source_reference_sha256: comparison.manifest.source.sha256,
    diff_sha256: comparison.sha256,
    diff_artifact: comparison.path,
  })
  expect(VisualValidationEvidenceListDescription).toContain(
    "required comparison manifest (diff_artifact) and its digest (diff_sha256)",
  )
  expect(evidence).toMatchObject({ diff_artifact: comparison.path, diff_sha256: comparison.sha256 })
  if (evidence.kind !== "reference_comparison") throw new Error("Expected comparison evidence")
  const checked: string[] = []
  const inspect = () =>
    inspectVisualEvidence(
      { reference_artifacts: [source], visual_validation_evidence: [evidence] },
      {
        mode: "reference_parity",
        artifactRoot: root,
        workspaceRoot: root,
        processIdentity: { taskID: "audit", cwd: root },
        renderScreenshot: async (input) => {
          checked.push(input.entrypointFile)
          return generate().png().toBuffer()
        },
      },
    )
  expect({ diagnostics: await inspect(), checked }).toEqual({ diagnostics: [], checked: [path.join(root, entry)] })
  const sameFile = { ...evidence, source_reference_artifact: screenshot }
  const sameSource = await inspectVisualEvidence(
    { reference_artifacts: [screenshot], visual_validation_evidence: [sameFile] },
    {
      mode: "reference_parity",
      artifactRoot: root,
      workspaceRoot: root,
      processIdentity: { taskID: "audit", cwd: root },
      renderScreenshot: () => generate().png().toBuffer(),
    },
  )
  expect(sameSource).toMatchObject([{ code: "screenshot_artifact_is_source_reference" }])
  expect(() => RenderedSkeletonPreviewArtifactSchema.parse("visual-html-skeleton/output.jpg")).toThrow(
    "generated PNG (.png)",
  )
  await fs.writeFile(path.join(root, screenshot), await generate().jpeg().toBuffer())
  expect(await inspect()).toMatchObject([
    { code: "screenshot_artifact_not_raster", message: expect.stringContaining("decode as PNG") },
  ])
}, 60_000)

test("F-267 per-scope Azure acquisition shares concurrent success and retries a rejected request", async () => {
  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => new Response(req.headers.get("authorization")),
  })
  const hooks = await AzureAuthPlugin({} as Parameters<typeof AzureAuthPlugin>[0], {
    azAvailable: true,
    acquireToken: async (scope) => {
      seen.push(scope)
      if (scope.includes("ai.azure.com") || seen.length === 1) throw new Error("acquisition failed")
      return { access: "local-fixture", expires: Date.now() + 3_600_000 }
    },
  })
  try {
    const loader = hooks.auth!.loader!
    const loaded = await loader(
      async () => ({ type: "external", methodID: "azure-cli" }),
      {} as Parameters<typeof loader>[1],
    )
    const request = loaded.fetch as typeof fetch
    const retry = () => request(server.url).then((response) => response.text())
    const failures = await Promise.allSettled([
      retry(),
      retry(),
      request("https://fixture.services.ai.azure.com/api/projects"),
    ])
    expect(failures.map((item) => item.status)).toEqual(["rejected", "rejected", "rejected"])
    expect(await Promise.all([retry(), retry()])).toEqual(["Bearer local-fixture", "Bearer local-fixture"])
    expect(await retry()).toBe("Bearer local-fixture")
    expect(seen).toEqual([
      "https://cognitiveservices.azure.com/.default",
      "https://ai.azure.com/.default",
      "https://cognitiveservices.azure.com/.default",
    ])
  } finally {
    await server.stop(true)
  }
})
