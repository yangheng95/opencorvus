import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import http from "node:http"
import { editorToolCallID } from "@/acp/agent-events"
import { Auth } from "@/auth"
import { verifiedPreviewListener } from "@/browser-preview/live-origins"
import { waitForBrowserPreviewUrlReachable } from "@/browser-preview/liveness"
import { ConfigPaths } from "@/config/paths"
import { Provider } from "@/provider/provider"
import { stateFor, globalStateFor } from "@/provider/provider-state"
import { CUSTOM_LOADERS } from "@/provider/vendor"
import { SessionTable } from "@/session/session.sql"
import { generatePKCE, startOAuthServer, stopOAuthServer, waitForOAuthCallback } from "@/plugin/openai/codex-loopback"
import { Config } from "@/config/config"
import { assertNoRedactedSecretsInPatch, redactConfigForDiagnostics } from "@/config/core"
import { Identifier } from "@/id/id"
import { ensureMissionSession, listGlobalMissionProcessRecoveryCandidates } from "@/mission/session"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { createProjectDeletionCleanupPlan, recoverProjectDeletionCleanup } from "@/project/deletion-cleanup"
import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProjectTable } from "@/project/project.sql"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { removeProvider } from "@/provider/removal"
import { QuickNoteRoutes } from "@/quicknote/routes"
import { createNote } from "@/quicknote/service"
import { RsiFrictionEventTable } from "@/rsi/rsi.sql"
import { startSandboxNetworkProxy } from "@/sandbox/network-proxy"
import { AutomationService } from "@/scheduler/automation-service"
import { Message, Session } from "@/session"
import { terminalizeRecoveredIncompleteAssistant } from "@/session/interrupted-assistant-recovery"
import { MessageStore } from "@/session/message-store"
import { SessionRewind } from "@/session/rewind"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { SkillManager } from "@/skill/manager"
import { readImportSkillRoots } from "@/skill/manager-bundles"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { Database, eq } from "@/storage/db"
import { directoryChangeTargets, resolveStaticPathArg } from "@/tool/bash-command"
import { Filesystem } from "@/util/filesystem"
import { assertCaptureViewport } from "@/visual-qa/evidence"
import { clipBoard, clipArtifactString } from "@/workbench/board"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase, 120_000)

function inProject(name: string, run: (directory: string, sibling: { path: string }) => Promise<void>) {
  test(
    name,
    async () => {
      await using project = await memoryDirectory()
      await using sibling = await memoryDirectory()
      await Instance.provide({ directory: project.path, fn: () => run(project.path, sibling) })
    },
    120_000,
  )
}

function user(sessionID: string) {
  return Session.updateMessage({
    sessionID,
    id: Identifier.ascending("message"),
    author: "user",
    agent: "work",
    role: "user",
    model: { providerID: "test", modelID: "wave113" },
    time: { created: Date.now() },
  })
}

async function assistant(session: Session.Info) {
  const parent = await user(session.id)
  const message: Message.Assistant = {
    id: Identifier.ascending("message"),
    sessionID: session.id,
    parentID: parent.id,
    role: "assistant",
    author: "work",
    agent: "work",
    providerID: "test",
    modelID: "wave113",
    path: { cwd: session.directory, root: session.directory },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  }
  await Session.updateMessage(message)
  return message
}

inProject(
  "BY-01/15 sibling sandbox retains the shared credential and inspection failure gets a retry receipt",
  async (_, sibling) => {
    const providerID = "wave113-shared"
    const model = providerID + "/chat"
    const key = crypto.randomUUID()
    await Auth.set(providerID, { type: "api", key })
    await Project.addSandbox(Instance.project.id, sibling.path)
    const provider = {
      [providerID]: {
        name: "Shared",
        npm: "@ai-sdk/openai-compatible",
        api: "https://wave.invalid/v1",
        models: { chat: { name: "Chat", limit: { context: 16000, output: 1024 } } },
      },
    }
    await Config.updateProjectPatch({ model, provider })
    await fs.mkdir(ProjectRuntimePaths.projectConfigRoot(sibling.path), { recursive: true })
    await fs.writeFile(ConfigPaths.projectFile(sibling.path), JSON.stringify({ model, provider }))
    const shared = await removeProvider({ providerID, scope: "project" })
    expect(shared).toMatchObject({
      status: "committed",
      residue: [{ owner: "credential", message: expect.stringContaining("shares") }],
    })
    expect(await Auth.get(providerID)).toMatchObject({ type: "api", key })
    using inspection = spyOn(Config, "snapshotForProject").mockRejectedValue(new Error("Unreadable sibling"))
    const uncertain = await removeProvider({ providerID, scope: "project" })
    expect(uncertain).toMatchObject({
      status: "committed_with_residue",
      credential: "residue",
      residue: [{ owner: "credential", message: expect.stringContaining("inspection") }],
    })
    expect(await Auth.get(providerID)).toMatchObject({ type: "api", key })
  },
)

test("BY-02 completed deletion releases temporary ownership while preserving replacement residue", async () => {
  await using project = await memoryDirectory()
  const registered = await Project.fromDirectory(project.path)
  const source = ProjectRuntimePaths.projectRuntimeRoot(project.path)
  await fs.mkdir(source, { recursive: true })
  const plan = await createProjectDeletionCleanupPlan({ projectID: registered.project.id, directory: project.path })
  const quarantine = plan.manifest.targets[0]!.quarantine
  await fs.rename(source, quarantine)
  Database.use((db) => db.delete(ProjectTable).where(eq(ProjectTable.id, registered.project.id)).run())
  await recoverProjectDeletionCleanup()
  await fs.mkdir(quarantine, { recursive: true })
  await fs.writeFile(path.join(quarantine, "marker"), "new owner")
  const recovery = await recoverProjectDeletionCleanup()
  expect(recovery.unreconciled[0]).toBeInstanceOf(AggregateError)
  expect(await fs.readFile(path.join(quarantine, "marker"), "utf8")).toBe("new owner")
  expect(await ProjectDirectoryAdmission.runRegistration([source], async () => "admitted")).toBe("admitted")
}, 120_000)

inProject(
  "BY-03 Mission discovery returns the primary owner and exact secondary execution directory",
  async (_, secondary) => {
    const projectID = Instance.project.id
    await Project.addSandbox(projectID, secondary.path)
    const session = await ensureMissionSession({
      defaultCwd: secondary.path,
      missionID: "secondary",
      productPillar: "work",
      heldExpertSquadIDs: ["base"],
    })
    await assistant(session)
    expect(listGlobalMissionProcessRecoveryCandidates({ scopeProjectID: projectID, limit: 10 })).toEqual([
      { projectID, sessionID: session.id, directory: secondary.path },
    ])
  },
)

inProject("BY-04/05 settlement checks the transaction owner and replays a durable superseded outcome", async () => {
  const session = await Session.create({ kind: "assistant" })
  const message = await assistant(session)
  const sessionID = session.id
  const messageID = message.id
  const part = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID,
    callID: "coordination",
    tool: "respond_agent_coordination",
  }
  const input = { request_id: "pending" }
  const start = Date.now()
  await Session.updatePart({ ...part, type: "tool", state: { status: "running", input, time: { start } } })
  await Session.updatePart({
    ...part,
    type: "tool",
    state: {
      status: "error",
      input,
      time: Message.completedToolTime(start, Date.now()),
      failure: toolFailureCauseFromUnknown({
        error: new Error("Superseded"),
        classification: "tool-execution",
        kind: "agent-coordination-action-superseded",
        originSite: "test.recovery",
      }),
    },
  })
  const frontier = [{ messageID, completedAt: Date.now() }]
  const changed = new Error("Lease lost")
  await expect(
    terminalizeRecoveredIncompleteAssistant(sessionID, undefined, frontier, () => {
      Database.requireActiveTransaction("test.recovery")
      throw changed
    }),
  ).rejects.toBe(changed)
  await terminalizeRecoveredIncompleteAssistant(sessionID, undefined, frontier)
  expect((await MessageStore.get({ sessionID, messageID })).info).toMatchObject({
    finish: "tool-calls",
    time: { completed: frontier[0]!.completedAt },
  })
})

inProject(
  "BY-06/07 partial restoration and repeated application to the same target have distinct file receipts",
  async (directory) => {
    const { id: sessionID } = await Session.create({ kind: "assistant" })
    const target = await user(sessionID)
    const message = await assistant(await Session.get(sessionID))
    const files = ["first.txt", "second.txt"].map((name) => path.join(directory, name))
    for (const file of files) await fs.writeFile(file, "after")
    await FileCheckpoints.record({
      sessionID,
      messageID: message.id,
      tool: "write",
      files: files.map((filePath) => ({
        filePath,
        existedBefore: true,
        beforeBytes: Buffer.from("before"),
        afterBytes: Buffer.from("after"),
      })),
    })
    const rewind = () => SessionRewind.rewindFiles(sessionID, target.id)
    const rename = Filesystem.renameAfterTransientContention
    {
      using failure = spyOn(Filesystem, "renameAfterTransientContention").mockImplementation(async (from, to) => {
        if (to === files[1]) throw new Error("Partial restoration")
        return rename(from, to)
      })
      await expect(rewind()).rejects.toThrow("Partial restoration")
    }
    await SessionRewind.preview(sessionID, target.id)
    expect(await fs.readFile(files[0]!, "utf8")).toBe("before")
    expect(await rewind()).toMatchObject({ applied: true })
    await fs.writeFile(files[0]!, "after")
    expect(await rewind()).toMatchObject({ applied: true })
    const events = Database.use((db) =>
      db.select().from(RsiFrictionEventTable).where(eq(RsiFrictionEventTable.session_id, sessionID)).all(),
    ).filter((row) => row.kind === "user_rewind")
    expect(new Set(events.map((row) => row.occurrence_id)).size).toBe(3)
    expect(events.map((row) => row.evidence.targetMessageID)).toEqual([target.id, target.id, target.id])
    expect(events.flatMap((row) => row.evidence.files).sort()).toEqual([files[0], files[1], files[0]].sort())
  },
)

test("BY-16 normalized bundles give each nested file to its nearest skill root", async () => {
  const doc = (name: string) => "---\nname: " + name + "\ndescription: " + name + " package\n---\n# " + name
  const roots = await readImportSkillRoots({
    files: [
      { path: "pack/parent/SKILL.md", content: doc("parent") },
      { path: "pack/parent/ref.md", content: "parent reference" },
      { path: "pack/parent/child/SKILL.md", content: doc("child") },
      { path: "pack/parent/child/data.txt", content: "child data" },
    ],
  })
  expect(
    Object.fromEntries(roots.map((root) => [root.info.name, root.files.map((file) => file.relativePath).sort()])),
  ).toEqual({ parent: ["SKILL.md", "ref.md"], child: ["SKILL.md", "data.txt"] })
})

inProject("BY-08 a mismatched project installation keeps the grant for its real owner", async (directory) => {
  const source = path.join(directory, ".opencorvus", "skill", "wrong-owner")
  await fs.mkdir(source, { recursive: true })
  await fs.writeFile(path.join(source, "SKILL.md"), "---\nname: actual-owner\ndescription: Owned skill\n---\n# Owner")
  const grant = { chat: { skills: { enabled: ["actual-owner"] } } }
  await Config.updateProjectPatch({ primary_assistant_capabilities: grant })
  await expect(SkillManager.remove({ kind: "path", source })).rejects.toMatchObject({ name: "SkillOwnershipError" })
  expect((await Config.getProject()).primary_assistant_capabilities).toMatchObject(grant)
})

inProject("BY-09 registration fences the original session directory during model validation", async (directory) => {
  const session = await Session.create({ kind: "assistant" })
  const input = { name: "Review", prompt: "Review changes", recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY" }
  await Config.updateProjectPatch({
    provider: {
      wave: {
        name: "Wave",
        npm: "@ai-sdk/openai-compatible",
        api: "https://wave.invalid/v1",
        models: { probe: { name: "Probe", limit: { context: 16000, output: 1024 } } },
      },
    },
  })
  await Auth.set("wave", { type: "api", key: crypto.randomUUID() })
  const model = await Provider.getModel("wave", "probe")
  using changed = spyOn(Provider, "getModel").mockImplementation(async () => {
    Database.use((db) =>
      db
        .update(SessionTable)
        .set({ directory: path.join(directory, "moved") })
        .where(eq(SessionTable.id, session.id))
        .run(),
    )
    return model
  })
  await expect(
    AutomationService.create({
      ...input,
      model: { providerID: "wave", modelID: "probe" },
      target: { scope: "session", sessionId: session.id },
    }),
  ).rejects.toThrow("Automation target session ownership changed")
})

test("BY-10/CB-35 loopback trust binds the listening process and a delayed success expires", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/slow") await Bun.sleep(250)
      return new Response("ready")
    },
  })
  try {
    const origin = server.url.origin
    expect(verifiedPreviewListener(process.pid, origin)).toMatchObject({ pid: process.pid, origin })
    expect(await waitForBrowserPreviewUrlReachable(origin, { timeoutMs: 2000 })).toBe(true)
    const start = Date.now()
    expect(await waitForBrowserPreviewUrlReachable(origin + "/slow", { timeoutMs: 40 })).toBe(false)
    expect(Date.now() - start).toBeLessThan(230)
  } finally {
    await server.stop(true)
  }
})

test("BY-11 sequential directory changes resolve each redirect against its own working directory", async () => {
  await using root = await memoryDirectory()
  for (const shell of ["bash", "pwsh"]) {
    const result = await shellCommandAnalysis("cd first; echo x > first.txt; cd second; echo y > second.txt", { shell })
    const changes = result.invocations.flatMap(directoryChangeTargets)
    expect(await Promise.all(changes.map((value) => resolveStaticPathArg(value, root.path)))).toEqual([
      path.join(root.path, "first"),
      path.join(root.path, "first", "second"),
    ])
    expect(result.fileWriteRedirectTargets).toEqual([
      path.join("first", "first.txt"),
      path.join("first", "second", "second.txt"),
    ])
  }
})

test("BY-12 lowercase apikey is a secret on both read and write", () => {
  const projection = redactConfigForDiagnostics({ provider: { demo: { options: { apikey: "sample" } } } })
  expect(projection.provider.demo.options.apikey).toBe("<redacted>")
  expect(() => assertNoRedactedSecretsInPatch(projection)).toThrow("provider.demo.options.apikey")
})

test("BY-14 the callback settles an HTTP failure from the exact exchange", async () => {
  const { lease, redirectUri } = await startOAuthServer()
  const state = crypto.randomUUID()
  const callback = waitForOAuthCallback(await generatePKCE(), state, redirectUri, lease)
  try {
    const original = globalThis.fetch
    using exchange = spyOn(globalThis, "fetch").mockResolvedValue(new Response("Denied", { status: 403 }))
    const response = await original(redirectUri + "?state=" + state + "&code=fixture")
    expect(response.status).toBe(502)
    expect(await response.text()).toContain("token exchange failed")
    await expect(callback.promise).rejects.toThrow("Token exchange failed: 403")
  } finally {
    callback.complete()
    await stopOAuthServer(lease)
  }
})

test("CB-30 editor call identities retain both message and provider identities across replay", () => {
  const identities = ["m1", "m2", "m1"].map((message) => editorToolCallID(message, "call-1"))
  expect(identities).toEqual(['["m1","call-1"]', '["m2","call-1"]', '["m1","call-1"]'])
})

test("CB-31 QuickNote route and service accept the same supplementary Unicode boundary", async () => {
  const content = "🌱".repeat(2000)
  const response = await QuickNoteRoutes().request("/notes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content }),
  })
  expect(await response.json()).toMatchObject({ code: 200, data: { summary: "🌱".repeat(15) } })
  expect(createNote({ content }).summary).toBe("🌱".repeat(15))
  expect(() => createNote({ content: content + "x" })).toThrow("2000")
})

test("CB-32 closing the proxy settles an in-flight ordinary upstream request", async () => {
  const entered = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const upstream = http.createServer((_req, res) => {
    res.once("close", () => closed.resolve())
    entered.resolve()
  })
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  const address = upstream.address()
  if (!address || typeof address === "string") throw new Error("Expected loopback TCP listener")
  const proxy = await startSandboxNetworkProxy({ allowedDomains: ["127.0.0.1"], allowPrivateTargets: true })
  const client = http.get({ host: "127.0.0.1", port: proxy.port, path: "http://127.0.0.1:" + address.port + "/" })
  client.on("error", () => client.destroy())
  try {
    await entered.promise
    await proxy.close()
    await closed.promise
    expect(proxy.stats().allowedRequests).toBe(1)
  } finally {
    client.destroy()
    upstream.closeAllConnections()
    upstream.close()
    await proxy.close()
  }
})

test("CB-33 workbench truncation retains valid characters and counts the actual omitted units", () => {
  expect(clipBoard("a".repeat(3999) + "🌱")).toBe("a".repeat(3999) + "\n...[truncated]")
  expect(clipArtifactString("b".repeat(1199) + "🌱!")).toBe("b".repeat(1199) + "\n...[truncated 3 chars]")
})

test("CB-34 one verified capture supports exactly its observed dimensions", () => {
  const viewport = { width: 1280, height: 720 }
  const capture = { requested_viewport: viewport, viewport: { ...viewport, capped: false } }
  expect(assertCaptureViewport(capture, viewport)).toEqual({ ...viewport, device_scale_factor: 1 })
  expect(() => assertCaptureViewport(capture, { ...viewport, width: 360 })).toThrow(
    "verified Browser Preview capture dimensions",
  )
})

inProject(
  "BY-13 project and global caches retry a transient vendor failure without a configuration change",
  async () => {
    const config = Config.Info.parse({ enabled_providers: ["anthropic"], provider: { anthropic: { models: {} } } })
    const key = crypto.randomUUID()
    await Auth.set("anthropic", { type: "api", key })
    for (const read of [stateFor, globalStateFor]) {
      {
        using failing = spyOn(CUSTOM_LOADERS, "anthropic").mockRejectedValue(new Error("Transient loader"))
        expect((await read(config)).issues).toContainEqual(expect.objectContaining({ phase: "provider.loader" }))
      }
      expect((await read(config)).providers.anthropic?.key).toBe(key)
    }
  },
)
