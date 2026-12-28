import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { BrowserOperatorViewport, BrowserSessionParamsSchema } from "@/browser-use/protocol"
import { isolatedTabViewport } from "@/browser-use/worker-entry.session"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { loadState } from "@/config/project"
import { buildResult } from "@/control/message"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { MulticaOpenCorvusMappingSchema, type MulticaSnapshot } from "@/expert-squad/multica/contracts"
import { packageFiles, writeSourcePackage } from "@/expert-squad/multica/package-projection"
import { previewForSnapshot } from "@/expert-squad/multica/preview"
import { Identifier } from "@/id/id"
import { grants } from "@/permission/authority-grants"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Instance } from "@/project/instance"
import { GenomeRepository } from "@/rsi/genome-repo"
import { AutomationService } from "@/scheduler/automation-service"
import { clearAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { AutomationRunTable, AutomationRunReceiptTable } from "@/scheduler/automation.sql"
import { assertPublicAutomation } from "@/scheduler/automation/views"
import { serverErrorResponse } from "@/server/error-handler"
import { SessionRoutes } from "@/server/routes/session"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { classifyPromptFile } from "@/session/text-mime"
import { parseSkillDocument } from "@/skill/external"
import { Skill } from "@/skill/skill"
import { Database, NotFoundError } from "@/storage/db"
import * as exa from "@/tool/exa-mcp"
import { Tool } from "@/tool/tool"
import { WebSearchTool } from "@/tool/websearch"
import { WebSearchService } from "@/tool/websearch-service"
import { discoverBuiltinSkills } from "../script/generate-builtin-skill-payload"
import { resolveBuiltinMissionSkillSourceRoot } from "../script/generate-builtin-mission-skill-payload"
import { conversationAuthority } from "./fixture/conversation-authority"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function withProject(run: () => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: run })
}

function sessionPost(sessionID: string) {
  const app = new Hono().onError(serverErrorResponse).route("/session", SessionRoutes())
  return async (operation: string, body: object) => {
    const response = await app.request(`/session/${sessionID}/${operation}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
}

test("F-164 accepts project attachments, local files and explicitly typed resources", () => {
  const file = { type: "file" as const, mime: "text/plain" }
  const url = pathToFileURL(import.meta.path).href
  const uri = "https://example.test/report"
  const source = { type: "resource" as const, uri, clientName: "reports", text: { value: uri, start: 0, end: uri.length } }
  expect(classifyPromptFile({ ...file, url: "/attachment/project/report.txt" }, "test")).toEqual({ kind: "stored" })
  expect(classifyPromptFile({ ...file, url }, "test")).toMatchObject({ kind: "file", filepath: import.meta.path })
  expect(classifyPromptFile({ ...file, url: uri, source }, "test")).toEqual({ kind: "resource", source })
})

test("F-213 embedded media and bytes share one canonical identity including parameters", () => {
  const part = classifyPromptFile({
    type: "file", mime: "text/plain; charset=utf-8; format=flowed",
    url: 'data:TEXT/PLAIN;format=flowed;CHARSET="UTF-8";base64,SGk',
  }, "sample")
  expect(part).toMatchObject({ kind: "data", data: { mime: "text/plain; charset=utf-8; format=flowed", bytes: Buffer.from("Hi") } })
})

test("F-164/F-213 prompt, command and inbox return their public admission errors before acceptance", () => withProject(async () => {
  const session = await Session.create({ kind: "assistant", title: "File admission" })
  const post = sessionPost(session.id)
  const messageID = Identifier.ascending("message")
  expect(await post("message", { messageID, parts: [] })).toMatchObject({
    status: 400, body: { error: [{ path: ["parts"], message: "Message parts must contain at least one item." }] },
  })
  for (const [url, reason] of [
    ["https://example.test/report", "unsupported file source"],
    ["ftp://example.test/report", "unsupported file source"],
    ["data:image/png;base64,SGk=", "data URL media type image/png does not match text/plain"],
    ["data:text/plain;base64,AB==", "invalid base64 payload"],
    ["data:text/plain;base64,", "expected non-empty base64 payload"],
    ["data:invalid;base64,SGk=", "invalid data URL media type"],
  ] as const) {
    const parts = [{ type: "file", mime: "text/plain", url }]
    for (const [operation, context, body] of [
      ["message", "prompt", { messageID, parts }],
      ["command", "command", { messageID, command: "review", arguments: "", parts }],
      ["inbox", "inbox", { parts, wakeup: false }],
    ] as const) {
      expect(await post(operation, body)).toMatchObject({
        status: 400, body: { data: { message: `session.${context} file part: ${reason}` } },
      })
    }
  }
}), 60_000)

test("F-168 isolated tabs inherit the opening size and reset independently of explicit resizes", () => {
  const viewport = { width: 1056, height: 704 }
  const session = BrowserSessionParamsSchema.parse({ action: "open", viewport })
  const override = BrowserOperatorViewport.parse({ width: 832, height: 608 })
  expect(isolatedTabViewport(session, override)).toEqual({ width: 832, height: 608 })
  expect(isolatedTabViewport(session, BrowserOperatorViewport.parse({ reset: true }))).toEqual(viewport)
  expect(isolatedTabViewport(session)).toEqual(viewport)
})

test("F-172 search service and tool project bounded records, sources and provider metadata", () => withProject(async () => {
  const { id: sessionID } = await Session.create({ kind: "assistant", title: "Search" })
  const executionAuthority = await conversationAuthority(sessionID)
  const text = ["One", "Two"].map(title =>
    `Title: ${title}\nURL: https://example.test/${title}\nPublished: N/A\nAuthor: N/A\nText: Evidence`,
  ).join("\n---\n")
  const transport = spyOn(exa, "exaMcpCall").mockResolvedValue({ text, result: { content: [{ type: "text", text }] } })
  try {
    const params = { query: "evidence", numResults: 1 }
    const hit = { title: "One", url: "https://example.test/One", provider: "exa", snippet: "Evidence" } as const
    expect(await WebSearchService.search({ ...params, executionAuthority })).toEqual({
      query: "evidence", provider: "exa", results: [{ ...hit, author: undefined, publishedAt: undefined }],
    })
    const tool = await WebSearchTool.init()
    const result = await tool.execute(params, {
      sessionID, messageID: Identifier.ascending("message"), callID: "search", agent: "chat", messages: [],
      abort: new AbortController().signal, metadata() {}, executionAuthority,
      executionSurface: Tool.executionSurface([WebSearchTool.id], []),
    })
    const metadata: Record<string, unknown> = result.metadata
    expect(metadata).toEqual({ provider: "exa", resultCount: 1, truncated: false })
    expect(result.sources).toMatchObject([{ ...hit, type: "source-url" }])
  } finally {
    transport.mockRestore()
  }
}), 60_000)

test("F-124 preview reports a project installation at the mapped Multica identity", async () => {
  await using project = await memoryDirectory()
  await using source = await memoryDirectory()
  const squad = crypto.randomUUID()
  const agent = crypto.randomUUID()
  const common = {
    workspace_id: crypto.randomUUID(), created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    archived_at: null, archived_by: null, avatar_url: null, name: "Report editor",
    description: "Prepare weekly reports.", instructions: "Summarize submitted evidence for the weekly report.",
  }
  const snapshot: MulticaSnapshot = {
    config: { server_url: "https://multica.example.org", workspace_id: common.workspace_id, token: "mul_" + crypto.randomUUID() },
    retrieval: { bytes: 0, responses: 0 }, skills: [],
    squad: { ...common, id: squad, creator_id: crypto.randomUUID(), leader_id: agent, member_count: 1, member_preview: [] },
    members: [{ id: crypto.randomUUID(), member_type: "agent", role: "leader", member_id: agent, squad_id: squad, created_at: common.created_at }],
    agents: [{
      ...common, id: agent, runtime_id: crypto.randomUUID(), runtime_mode: "local", runtime_config: {},
      custom_args: [], mcp_config: { mcpServers: {} }, mcp_config_redacted: false, has_custom_env: false,
      custom_env_key_count: 0, visibility: "public", permission_mode: "private", invocation_targets: [],
      status: "ready", max_concurrent_tasks: 1, model: "", thinking_level: "", owner_id: null, skills: [],
    }],
  }
  const mapping = MulticaOpenCorvusMappingSchema.parse({
    agents: { [agent]: { base_role: "delegated-worker" } }, mcp_replacements: [], mcp_omissions: [],
  })
  const ready = await previewForSnapshot(snapshot, mapping, project.path)
  const sourceDirectory = path.join(source.path, "package")
  await writeSourcePackage(sourceDirectory, packageFiles(snapshot, ready, mapping))
  const installed = await ExpertSquadPackageManager.importDirectory({
    projectDirectory: project.path, sourceDirectory, installationScope: "project",
  })
  expect(await previewForSnapshot(snapshot, mapping, project.path)).toMatchObject({
    targetID: installed.after.id, sourceDigest: ready.sourceDigest,
    blockers: [`Expert squad multica/${installed.after.id} is already installed in this project.`],
  })
}, 60_000)

test("F-69 identical declarations change provenance, and clearing a session override reveals its true owner", async () => {
  await using project = await memoryDirectory()
  await using managed = await memoryDirectory()
  const prior = process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR
  process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR = managed.path
  try {
    await fs.mkdir(path.join(project.path, ".opencorvus"))
    await fs.writeFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({
      prompt: { shared: "same" },
    }))
    await fs.writeFile(path.join(managed.path, "opencorvus.jsonc"), JSON.stringify({
      security_preset: "read-only", prompt: { policy: "fixed" },
    }))
    const { config } = await loadState({
      readOnly: true, directory: project.path, worktree: project.path,
      globalFileOverride: { filepath: Config.globalConfigFile(), config: {
        prompt: { shared: "same", inherited: "shared", policy: "fixed" }, permission_mode: "ask",
      } },
    })
    const inherited = { shared: "project", inherited: "global", policy: "managed" }
    expect(EffectiveConfig.origins(config)).toMatchObject({
      prompt: inherited, security_preset: "managed", permission_mode: "managed",
    })
    const preview = Config.previewOverlayUpdate(config, {}, { prompt: { shared: "same" } })
    expect(EffectiveConfig.origins(preview.effective)).toMatchObject({ prompt: { ...inherited, shared: "session" } })
    const cleared = Config.previewOverlayUpdate(config, preview.nextOverlay, { prompt: { shared: null } })
    expect(EffectiveConfig.origins(cleared.effective)).toMatchObject({ prompt: inherited })
    expect(JSON.parse(JSON.stringify(preview.effective))).toEqual(JSON.parse(JSON.stringify(config)))
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Config owner" })
      const owner = { sessionID: session.id, projectID: session.projectID }
      const committed = await Session.mergeConfigOverlayInProject({ ...owner, patch: { prompt: { shared: "same" } } })
      expect(EffectiveConfig.origins(committed.effective)).toMatchObject({
        prompt: { shared: "session", policy: "managed" },
      })
      const child = await Session.create({ kind: "assistant", parentID: session.id, title: "Child" })
      const read = () => EffectiveConfig.effective({ sessionID: child.id })
      expect(EffectiveConfig.origins(await read())).toMatchObject({ prompt: { shared: "session", policy: "managed" } })
      await Session.mergeConfigOverlayInProject({ ...owner, patch: { prompt: { shared: null } } })
      expect(EffectiveConfig.origins(await read())).toMatchObject({ prompt: { shared: "project", policy: "managed" } })
    } })
  } finally {
    if (prior === undefined) delete process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR
    else process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR = prior
  }
}, 60_000)

test("F-141 ordinary prediction abstention returns the nullable response and stale source identity returns conflict", () => withProject(async () => {
  const session = await Session.create({ kind: "assistant", title: "Prediction owner" })
  const post = sessionPost(session.id)
  const ids = { inputMessageID: Identifier.ascending("message"), assistantMessageID: Identifier.ascending("message") }
  const request = { ...ids, trigger: "live" }
  await Config.updateProjectPatch({ composer_predictions: { enabled: false } })
  expect(await post("composer-prediction", request)).toEqual({
    status: 200, body: { ...ids, suggestion: null, promptVersion: "v6" },
  })
  await Config.updateProjectPatch({ composer_predictions: { enabled: true } })
  expect(await post("composer-prediction", request)).toEqual({ status: 409, body: { code: "PredictionSourceChanged" } })
}), 60_000)

test("F-99 tombstones preserve immutable run and Fire history while active admission stays fenced", () => withProject(async () => {
  const definition = await AutomationService.create({
    name: "History", target: { scope: "project", projectIds: [Instance.project.id] },
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "Read receipt",
  })
  const fire = AutomationService.listFireHistory(definition.id)[0]!
  Database.immediateTransaction(db => {
    clearAutomationFireFrontierInTransaction(db, definition.id)
    db.insert(AutomationRunTable).values({
      id: "historical-run", automation_revision_id: definition.revisionId, fire_id: fire.fireId,
      started_at: fire.scheduledDueAt,
    }).run()
    db.insert(AutomationRunReceiptTable).values({
      id: "historical-receipt", run_id: "historical-run", outcome: "succeeded", time_created: fire.scheduledDueAt + 100,
    }).run()
  })
  expect(AutomationService.remove(definition.id, definition.revisionId)).toEqual({ id: definition.id, name: "History" })
  expect(AutomationService.listRuns(definition.id)).toMatchObject([
    { id: "historical-run", fireId: fire.fireId, outcome: "succeeded" },
  ])
  expect(AutomationService.listFireHistory(definition.id)).toMatchObject([
    { fireId: fire.fireId, automationRevisionId: definition.revisionId, state: "succeeded" },
  ])
  expect(() => assertPublicAutomation(definition.id)).toThrow(NotFoundError)
}), 60_000)

test("F-179 observation of an uninitialized genome gives an empty page and a scoped missing-generation error", async () => {
  const input = { scope: "project" as const, projectID: "uninitialized-project" }
  expect(await GenomeRepository.listGenerations(input)).toEqual([])
  await expect(GenomeRepository.diffCommit({ ...input, commitSha: "factory" })).rejects.toMatchObject({
    code: "generation_not_found", status: 404, context: { scopeKey: "project:uninitialized-project" },
  })
})

test("F-247 active grants hydrate only from the owning request, newest first, across terminal events and projects", async () => {
  const owner = {
    project_id: "north", session_id: "session", task_id: "task", message_id: "message", tool_call_id: "call",
    mode: "ask" as const, policy_revision: "revision", provider_kind: "builtin", provider_id: "builtin",
    provider_digest: "builtin", tool_name: "webfetch", effect_class: "network", scope_version: "3",
    scope: { host: "example.test" }, fingerprint: "scope", summary: "Fetch report",
  }
  Database.immediateTransaction(db => {
    for (const id of ["first", "revoked", "expired", "second", "other"]) {
      const request = { request_id: id, time_created: 1 }
      db.insert(PermissionLedgerTable).values({
        ...request, ...owner, id: "request-" + id, event_type: "requested", project_id: id === "other" ? "south" : "north",
      }).run()
      db.insert(PermissionLedgerTable).values({
        ...request, id: "grant-" + id, event_type: "grant_created", decision_slot: id, decision_scope: "project",
      }).run()
      if (id === "revoked" || id === "expired") {
        db.insert(PermissionLedgerTable).values({
          ...request, id: "terminal-" + id, event_type: id, source_event_id: "grant-" + id,
        }).run()
      }
    }
  })
  expect(await grants("north")).toMatchObject(["second", "first"].map(id => ({
    ...owner, id: "grant-" + id, request_id: id, decision_scope: "project", event_type: "grant_created",
  })))
  expect(await grants("south")).toMatchObject([{ id: "grant-other", project_id: "south" }])
})

test("F-136 panel actions, attachments and references accumulate across the entire Control turn", () => {
  const sessionID = Identifier.ascending("session")
  const info: Message.Assistant = {
    sessionID, id: Identifier.ascending("message"), role: "assistant", author: "control", agent: "control",
    parentID: Identifier.ascending("message"), providerID: "test", modelID: "test", time: { created: 1, completed: 5 },
    finish: "stop", cost: 0, path: { cwd: import.meta.dir, root: import.meta.dir },
    tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const action = { type: "select_session", sessionID: "report" } as const
  const attachments = ["first", "second"].map(name => ({ mime: "image/png", url: `/attachment/project/${name}.png` }))
  const outputs = [
    { kind: "created", task_id: "review" },
    { kind: "panel_response", session_id: "report", local_action: action, attachments: [attachments[0]] },
    { kind: "panel_response", attachments: [attachments[1]] },
    { rows: [] },
  ]
  const parts = outputs.map((output, i) => Message.ToolPart.parse({
    type: "tool", id: Identifier.ascending("part"), messageID: info.id, sessionID, callID: "call-" + i,
    tool: ["panel_create_task", "panel_select_workspace", "panel_screenshot", "panel_query_task"][i],
    state: { status: "completed", input: {}, title: "Result", output: JSON.stringify(output), metadata: {}, time: { start: 2, end: 3 } },
  }))
  const final = { info: { ...info, id: Identifier.ascending("message") }, parts: [] }
  expect(buildResult(final, [{ info, parts }, final])).toEqual({
    kind: "created", task_id: "review", session_id: "report", local_action: action, attachments,
    control_session_id: sessionID, message_id: final.info.id,
    tool_result_refs: parts.map(part => ({
      session_id: sessionID, message_id: info.id, part_id: part.id, call_id: part.callID, tool_name: part.tool,
    })),
  })
})

test("F-27 the review command resolves evidence guidance and the general Mission source declares native tools", () => withProject(async () => {
  const review = await Command.get(Command.Default.REVIEW)
  if (review.source !== "command") throw new Error("Expected the built-in review command")
  const prompt = Command.substitute(review.template, Instance.worktree, () => "staged changes")
  expect(prompt).toContain("Input: staged changes")
  expect(prompt).toContain("Search the repository for comparable implementations and read their tests and callers.")
  expect(prompt).toContain("Check library usage against the installed version and its official documentation.")
  const root = path.resolve(import.meta.dir, "../../..")
  const inputs = await discoverBuiltinSkills(root, { sourceRoot: resolveBuiltinMissionSkillSourceRoot(root) })
  const { skillPath } = inputs.find(input => input.name === "general")!
  const markdown = parseSkillDocument(await fs.readFile(skillPath), skillPath)
  const definition = Skill.parseDefinition(markdown.data, skillPath)
  expect(definition.required_tools).toEqual([
    "panel_expert_squad_inspect", "panel_create_task", "panel_query_task", "panel_query_task_artifacts",
    "panel_read_task_artifact", "panel_read_task_message", "panel_read_task_dispatch_evidence",
    "panel_complete_mission", "panel_block_mission", "panel_resume_task", "panel_extend_task_acceptance",
    "panel_cancel_task", "panel_respond_interaction",
  ])
}), 60_000)
