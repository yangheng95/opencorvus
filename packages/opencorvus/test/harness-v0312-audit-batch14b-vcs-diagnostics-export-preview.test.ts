import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { PNG } from "pngjs"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { ConfigPaths } from "@/config/paths"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Identifier } from "@/id/id"
import { Session } from "@/session"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Database } from "@/storage/db"
import { prepareInteractiveArtifact, insertInteractiveArtifactInTransaction } from "@/interactive-artifact/persist"
import { PermissionAuthority } from "@/permission/authority"
import { Config } from "@/config/config"
import { Skill } from "@/skill/skill"
import { skillAdmission } from "@/skill/eligibility"
import { normalizeCandidateSpec, localCommandIssues } from "@/mcp/discovery-candidate"
import { describeToolInventories } from "@/mcp/project-catalog"
import {
  persistBrowserPreviewEvidence, persistBrowserPreviewTarget, readBrowserPreviewEvidenceByID,
  readBrowserPreviewEvidenceArtifact,
} from "@/browser-preview/persist"
import { BrowserPreviewTarget, resolveBrowserPreviewTarget } from "@/browser-preview/target"
import { createEngineGitCheckpointTask, prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { request } from "./fixture/openapi"

afterEach(resetMemoryDatabase)

async function startReply(sessionID: string, created: number) {
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
    time: { created: created - 20 }, model: { providerID: "test", modelID: "test" },
  })
  const assistant = {
    sessionID, role: "assistant" as const, author: "chat", agent: "chat", parentID: input.id,
    providerID: "test", modelID: "test", path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0, tokens: { input: 8, output: 4, reasoning: 0, total: 12, cache: { read: 0, write: 0 } },
  }
  const messageID = Identifier.ascending("message")
  await Session.updateMessage({ ...assistant, id: messageID, time: { created } })
  return { assistant, messageID }
}

test("standalone trace directs the caller to session events and export retains the exact transcript and artifacts", async () => {
  await using project = await memoryDirectory()
  const { session, artifact, messages, completed } = await Instance.provide({ directory: project.path, fn: async () => {
    const sessionID = (await Session.create({ kind: "assistant", title: "Standalone evidence" })).id
    const completed = Date.now() + 5000
    const { assistant, messageID } = await startReply(sessionID, completed - 80)
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Raw  原文\r\n  /example/path\n",
    })
    const artifact = await prepareInteractiveArtifact({
      sessionID, messageID, requestPartID: Identifier.ascending("part"), ordinal: 0,
      payload: { schemaVersion: "1", renderer: "document@1", title: "Notes", markdown: "# Export\n" },
    })
    Database.immediateTransaction(db => insertInteractiveArtifactInTransaction(db, artifact))
    await Session.updatePart({
      id: Identifier.ascending("part"), sessionID, messageID, type: "interactive-artifact", artifactID: artifact.id,
    })
    await Session.updateMessage({ ...assistant, id: messageID, time: { created: completed - 80, completed: completed + 0.5 } })
    await Session.updateMessage({
      ...assistant, id: Identifier.ascending("message"), summary: true, author: "compaction", agent: "compaction",
      time: { created: completed + 1, completed: completed + 50 },
    })
    return { session: await Session.get(sessionID), artifact, messages: await Session.messages({ sessionID }), completed }
  } })
  expect(await request(project.path, "GET", `/session/${session.id}/trace`)).toMatchObject({
    status: 404, body: { name: "NotFoundError", data: { message: expect.stringContaining(`GET /session/${session.id}/events`) } },
  })
  const result = await request(project.path, "GET", `/export/session/${session.id}`)
  expect(result).toEqual({
    status: 200,
    body: {
      session: { id: session.id, title: session.title, time: session.time, lastSettledAt: completed },
      messages, artifacts: [artifact],
    },
  })
})

test("permission history keeps raw deltas and resolves an allowed inline request's retirement", async () => {
  await using project = await memoryDirectory()
  const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "workspace_auto" })
    const session = await Session.create({ kind: "assistant", title: "Permission facts" })
    const args = { filePath: path.join(project.path, "receipt.txt"), content: "reviewed" }
    await PermissionAuthority.authorizeAndExecute({
      projectID: Instance.project.id, sessionID: session.id, messageID: Identifier.ascending("message"),
      toolCallID: "call_write", providerKind: "builtin", providerID: "builtin", toolName: "write", args,
    }, () => fs.writeFile(args.filePath, args.content))
    return session.id
  } })
  const response = await request(project.path, "GET", "/permission/history")
  expect(response.status).toBe(200)
  const rows = response.body as Awaited<ReturnType<typeof PermissionAuthority.history>>
  expect(rows.map(row => row.event_type)).toEqual(["stale", "allowed_once", "requested"])
  expect(rows[0]).toMatchObject({
    session_id: null, tool_name: null, source_event_id: rows[1]!.id,
    facts: {
      kind: "retirement", sessionID, toolName: "write", summary: rows[2]!.summary,
      decision: { type: "allowed_once", id: rows[1]!.id, actorID: "workspace-auto-policy" },
    },
  })
})

test("discovery reports missing resources and groups entire equivalent inventories without losing server identity", async () => {
  await using project = await memoryDirectory()
  const missing = path.join(project.path, "previous", "service.mjs")
  const command = [process.execPath, missing]
  const candidate = normalizeCandidateSpec({
    ecosystem: "codex", sourceScope: "project", sourceLabel: "Local tools", sourcePath: path.join(project.path, "tools.json"),
    name: "previous", command: command[0], args: [missing],
  }, { home: project.path, env: process.env, projectDir: project.path, defaultScope: "project", configuredMcp: {} })
  expect(candidate.reason).toBe("command[1] missing_resource")
  expect(localCommandIssues([project.path], project.path, process.env)).toEqual([{ code: "invalid_executable", argumentIndex: 0 }])
  const tools = ["inspect", "close"].map(name => ({ name, description: name, inputSchema: { type: "object" as const } }))
  const inventory = describeToolInventories([
    { serverID: "previous", tools, commandIssues: localCommandIssues(command, project.path, process.env) },
    { serverID: "current", tools: tools.toReversed(), commandIssues: [] },
    { serverID: "different", tools: tools.map(tool => ({ ...tool, description: "Other service" })), commandIssues: [] },
  ])
  expect(inventory.previous).toEqual(tools.map(({ name, description }) => ({
    name, description, equivalentServerIDs: ["current"], commandIssues: [{ code: "missing_resource", argumentIndex: 1 }],
  })))
  expect(inventory.current?.[0]).toMatchObject({ name: "close", equivalentServerIDs: ["previous"] })
  expect(inventory.different?.[0]).toEqual({ name: "inspect", description: "Other service" })
})

test("the live MCP tools endpoint keeps each equivalent server independently connected", async () => {
  await using project = await memoryProject("mcp-inventory")
  const peers = new Set<McpServer>()
  const listener = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const name = new URL(req.url).pathname.slice(1)
      const server = new McpServer({ name, version: "1.0.0" })
      peers.add(server)
      server.registerTool("identify", {}, async () => ({ content: [{ type: "text", text: name }] }))
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(transport)
      return transport.handleRequest(req)
    },
  })
  try {
    const names = ["older", "newer"]
    const mcp = Object.fromEntries(names.map(name => [name, {
      type: "remote", url: new URL(name, listener.url).href, transport: "streamable-http", oauth: false,
    }]))
    const config = ConfigPaths.projectFile(project.path)
    await fs.mkdir(path.dirname(config), { recursive: true })
    await fs.writeFile(config, JSON.stringify({ mcp }))
    expect(await request(project.path, "GET", "/project/current")).toMatchObject({
      status: 200, body: { worktree: project.path },
    })
    for (const name of names) {
      expect(await request(project.path, "POST", "/mcp/connect", { name })).toEqual({ status: 200, body: true })
    }
    expect(await request(project.path, "GET", "/mcp/project")).toMatchObject({ status: 200, body: {
      older: { status: "connected" }, newer: { status: "connected" },
    } })
    expect(await request(project.path, "GET", "/mcp/tools")).toMatchObject({ status: 200, body: {
      older: [{ name: "identify", equivalentServerIDs: ["newer"] }],
      newer: [{ name: "identify", equivalentServerIDs: ["older"] }],
    } })
    expect(await request(project.path, "POST", "/mcp/disconnect", { name: "older" })).toEqual({ status: 200, body: true })
    expect(await request(project.path, "GET", "/mcp/project")).toMatchObject({ status: 200, body: {
      older: { status: "disabled", reason: "manual_disconnect" }, newer: { status: "connected" },
    } })
  } finally {
    await Promise.all([...peers].map(peer => peer.close()))
    await listener.stop(true)
  }
}, 60_000)

test("external instructions identify their disable flag and admitted external Skills surface undeclared prerequisites", async () => {
  await using project = await memoryProject("external-provenance")
  const file = path.join(project.path, "CLAUDE.md")
  await fs.writeFile(file, "External project instructions")
  const name = "external-review"
  const dir = path.join(project.path, ".claude", "skills", name)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, "SKILL.md"), "---\ndescription: Review an external project\n---\n# Review\n")
  const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
    const skill = await Skill.get(name)
    expect(skill).toMatchObject({ external_ecosystem: "claude", required_tools: [] })
    expect(skillAdmission(skill!, [{ permission: "skill", pattern: name, action: "allow" }])).toBe("allow")
    const session = await Session.create({ kind: "assistant", title: "External diagnostics" })
    await startReply(session.id, Date.now())
    Database.immediateTransaction(db => SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
      sessionID: session.id, agent: "chat", toolID: "skill",
      baselineEntries: SessionRuntimeContext.normalizeSkillCatalogEntries([skill!]),
    }))
    return session.id
  } })
  expect(await request(project.path, "GET", `/session/${sessionID}/instructions`)).toMatchObject({
    status: 200, body: expect.arrayContaining([expect.stringContaining("CLAUDE.md [Claude, automatic discovery, OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT=1")]),
  })
  expect(await request(project.path, "GET", `/session/${sessionID}/context`)).toMatchObject({
    status: 200, body: { composition: { skillDetail: { prerequisiteWarnings: [
      { skillName: name, ecosystem: "claude", code: "undeclared_external_prerequisites" },
    ] } } },
  })
})

test("preview target separates verified captures and readable comparisons by revision, viewport, state and region", async () => {
  await using project = await memoryDirectory()
  const projectRoot = project.path
  await Instance.provide({ directory: projectRoot, fn: async () => {
    const taskID = await createEngineGitCheckpointTask({ projectPath: projectRoot, title: "Region evidence" }, prepareDirectoryTaskBinding)
    const dimensions = { width: 320, height: 240 }
    const desktop = { id: "desktop" as const, labelKey: "desktop", ...dimensions }
    const url = "https://example.org/"
    const target = await persistBrowserPreviewTarget({ taskID, url, viewports: [desktop] })
    const dir = ProjectRuntimePaths.browserPreviewJobRoot(projectRoot, taskID, Identifier.ascending("artifact"))
    await fs.mkdir(dir, { recursive: true })
    const manifestPath = path.join(dir, "manifest.json")
    await fs.writeFile(manifestPath, "{}")
    const scope = { taskID, projectRoot, targetID: target.id, targetLocator: target.locator, viewportID: desktop.id, manifestPath, diagnostics: [] }
    const bytes = PNG.sync.write(new PNG({ ...dimensions }))
    const capture = path.join(dir, "desktop.png")
    await fs.writeFile(capture, bytes)
    const pageID = await persistBrowserPreviewEvidence({
      ...scope, operationKind: "preview-capture", status: "passed", summary: "Page",
      capture: { captured: true, passed: true, path: capture, sha: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
        url, requested_viewport: dimensions, viewport: { ...dimensions, capped: false } },
    })
    const page = await readBrowserPreviewEvidenceByID({ projectRoot, taskID, evidenceID: pageID })
    const source = page!.evidence.resourceRefs.capture!
    const artifactPaths = {
      source_crop: path.join(dir, "source.png"), implementation_crop: path.join(dir, "implementation.png"),
      side_by_side: path.join(dir, "pair.png"),
    }
    for (const file of Object.values(artifactPaths)) await fs.writeFile(file, bytes)
    const compare = (regionID: string, stateID: string, now: number) => persistBrowserPreviewEvidence({
      ...scope, operationKind: "reference-comparison", status: "passed", summary: "Region", regionID, stateID,
      cropIntent: "full-region", artifactPaths, now,
      capture: { operation: "reference-comparison", manifest_path: manifestPath, region: { source_artifact: source } },
    })
    const now = Date.now()
    await compare("header", "open", now)
    const closed = await compare("header", "closed", now + 1)
    const open = await compare("header", "open", now + 2)
    const read = async () => BrowserPreviewTarget.parse(await resolveBrowserPreviewTarget({
      projectRoot, taskID, isVisible: async () => true,
    }))
    const identity = { targetRevision: target.locator.catalog_revision, viewportID: "desktop", regionID: "header", status: "passed" }
    expect(await read()).toMatchObject({
      latestEvidenceIDs: { desktop: pageID },
      latestComparisonEvidence: [
        { ...identity, stateID: "open", evidenceID: open }, { ...identity, stateID: "closed", evidenceID: closed },
      ],
    })
    expect(await readBrowserPreviewEvidenceArtifact({ projectRoot, taskID, evidenceID: open, artifactName: "side-by-side" })).toEqual(bytes)
    const revised = await persistBrowserPreviewTarget({ taskID, url, viewports: [{ ...desktop, labelKey: "renamed" }] })
    expect(revised.locator.catalog_revision).toBeGreaterThan(target.locator.catalog_revision)
    expect(await read()).toMatchObject({ latestEvidenceIDs: { desktop: pageID }, latestComparisonEvidence: [] })
  } })
}, 60_000)
