import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { dynamicTool, type Tool as AITool } from "ai"
import z from "zod"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { persistBrowserPreviewTarget } from "@/browser-preview/persist.targets"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { setMcpAppToolBinding, setMcpToolAuthorityBinding } from "@/mcp/app-binding"
import { inboxRows } from "@/memory/project/inbox"
import { ProjectMemory } from "@/memory/project-memory"
import { insertEntry } from "@/memory/project-memory-entry"
import { Instance } from "@/project/instance"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionDeletionCleanupTestHooks } from "@/session/deletion-cleanup"
import { SessionProcessor } from "@/session/processor"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { SessionDeleteResult, TaskDeleteResult } from "@/task-api/contracts"
import { bindSurfaceTools, createToolExecutionSurface, type SurfaceDynamicTool } from "@/tool/execution-surface"
import { RunScriptTool } from "@/tool/run-script"
import { createMcpSurface } from "@/tool/surface-mcp"
import { createTask } from "./fixture/conversation-artifact"
import { conversationAuthority } from "./fixture/conversation-authority"
import { assistantOccurrence, binding } from "./fixture/mcp-app"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { operation, request } from "./fixture/openapi"
import { toolSchemaModel } from "./fixture/tool-schema-model"

afterEach(resetMemoryDatabase)

test.each(["physically_deleted", "physically_deleted_with_residue", "tombstoned"] as const)(
  "Session %s and replay disclose the tree's recoverable inputs without changing their bytes",
  async status => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const root = await Session.create(status === "tombstoned" ? {
        kind: "mission",
        title: "Retire Mission",
        metadata: { mission: {
          id: "retention", channelKey: "mission:retention", cwd: project.path,
          productPillar: "work", visibleExpertSquadIDs: ["base"],
        } },
      } : { kind: "assistant", title: "Retire conversation" })
      const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Child" })
      const other = await Session.create({ kind: "assistant", title: "Keep" })
      const capture = (occurrenceID: string, owner: Session.Info, sessionID?: string) =>
        Database.immediateTransaction(db => insertEntry(db, {
          version: 1, projectID, occurrenceKind: "message", occurrenceID, sessionID,
          ownerKind: "conversation", ownerID: owner.id, ownerNameAtCapture: owner.title,
          surface: "session.inbox", timeCreated: Date.now(), text: `Original ${occurrenceID}`, attachments: [], context: [],
        }))
      capture("owner", root)
      capture("both", child, child.id)
      capture("source", other, child.id)
      capture("independent", other, other.id)
      const stored = () => Database.readSnapshot(db => inboxRows(db, projectID).map(({ fileID, content }) => ({ fileID, content })))
      const before = stored()
      const remove = () => EngineService.deleteSession(root.id, { projectID })
      const deleted = await (async () => {
        if (status !== "physically_deleted_with_residue") return remove()
        await fs.mkdir(ProjectRuntimePaths.rootSessionRuntimeRoot(root.directory, root.id), { recursive: true })
        using hook = SessionDeletionCleanupTestHooks.installBeforeCommittedTargetCleanup(() => {
          throw new Error("Cleanup pending")
        })
        return await remove()
      })()
      expect(deleted).toMatchObject({ status, retainedProjectMemoryEntries: 3 })
      expect(ProjectMemory.read(projectID)).toMatchObject({ pendingCount: 1, unresolvedCount: 3 })
      expect(stored()).toEqual(before)
      for (const [index, occurrenceID] of ["owner", "both", "source"].entries()) {
        expect(ProjectMemory.readRecovery(projectID, { occurrenceID })).toMatchObject({
          status: "available", ownerResolution: "unresolved", content: before[index]!.content,
        })
      }
      // A delayed capture can reach the protected inbox after the initial receipt.
      capture("delayed", other, child.id)
      const afterCapture = stored()
      const replay = await remove()
      expect(replay).toMatchObject({
        status: status === "tombstoned" ? status : "physically_deleted",
        retainedProjectMemoryEntries: 4, residue: [],
      })
      expect(await remove()).toEqual(replay)
      expect(stored()).toEqual(afterCapture)
      expect(ProjectMemory.readRecovery(projectID, { occurrenceID: "delayed" })).toMatchObject({
        status: "available", content: afterCapture[4]!.content,
      })
    } })
  }, 30_000,
)

test("Mission cleanup history still parses every pre-disclosure Session disposition", () => {
  const common = { ok: true, sessionID: "ses_history", authorizationAuditRetained: true } as const
  const physical = { ...common, sessionHistoryRetained: false, cleanupOperationID: "cleanup_history" } as const
  const legacy: SessionDeleteResult[] = [
    { ...common, status: "tombstoned", sessionHistoryRetained: true, residue: [] },
    { ...physical, status: "physically_deleted", residue: [] },
    { ...physical, status: "physically_deleted_with_residue", residue: [{ path: "runtime", message: "Busy" }] },
  ]
  for (const cleanup of legacy) {
    expect(SessionDeleteResult.parse(cleanup)).toEqual(cleanup)
  }
})

test.each([
  { preview: "none", residue: false },
  { preview: "target", residue: false },
  { preview: "none", residue: true },
  { preview: "target", residue: true },
  { preview: "directory", residue: true },
])(
  "Task tombstone reports Browser Preview storage ($preview) with residue=$residue",
  async ({ preview, residue }) => {
    await using project = await memoryDirectory()
    const { taskID } = await createTask(project.path, "Retained preview")
    if (preview === "target") {
      await persistBrowserPreviewTarget({
        taskID, url: "http://localhost:3000/",
        viewports: [{ id: "desktop", labelKey: "desktop", width: 1280, height: 800 }],
      })
    }
    if (preview === "directory") {
      await fs.mkdir(ProjectRuntimePaths.browserPreviewJobRoot(project.path, taskID, "capture"), { recursive: true })
    }
    const remove = async () => {
      const result = await request(project.path, "DELETE", `/task/${taskID}`, { surface: "api", reason: "Retire Task" })
      expect(result.status).toBe(200)
      return TaskDeleteResult.parse(result.body)
    }
    const commit = {
      taskID, committed: true, disposition: "tombstoned", auditGraphRetained: true,
      browserPreviewEvidenceRetained: preview !== "none",
    } as const
    if (residue) {
      const decisions = ProjectRuntimePaths.decisionLogPaths(project.path, taskID).absolute
      await fs.mkdir(decisions, { recursive: true })
      expect(await remove()).toMatchObject({ ...commit, outcome: "deleted_with_residue", residuePaths: [decisions] })
      await fs.rmdir(decisions)
    } else {
      expect(await remove()).toEqual({ ...commit, outcome: "deleted" })
    }
    expect(ProtocolStore.latestTaskEvent(taskID, "task.deleted")).toMatchObject({ taskID, type: "task.deleted" })
    expect(await remove()).toEqual({ ...commit, outcome: "deleted" })
  }, 30_000,
)

test("QuickJS reports authorized MCP tools in declaration order and unlocks only the writable binding", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "full_access" })
    const { session, assistant } = await assistantOccurrence()
    const config = await Config.get()
    const model = toolSchemaModel(assistant.modelID, assistant.providerID)
    const abort = new AbortController().signal
    const processor = SessionProcessor.create({ sessionID: session.id, assistantMessage: assistant, model, abort })
    const executionAuthority = await conversationAuthority(session.id)
    const dynamic = new Map<string, SurfaceDynamicTool>()
    const mounted: Record<string, AITool> = {}
    const buildSurface = () => bindSurfaceTools(createToolExecutionSurface({
      toolIDs: ["read", ...Object.keys(mounted), "edit", "artifact_read", "run_script"],
      permission: [{ permission: "private", pattern: "*", action: "deny" }],
    }), dynamic.values())
    const { prepareMcpTool } = createMcpSurface({
      config, model, session, processor, agentID: "work",
      agent: sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("work", { config })),
      messages: [], occurrenceID: assistant.parentID, prompt: undefined,
      harnessGrants: createHarnessGrantSet({
        context: { kind: "conversation", agent_id: "work" }, owner_revision: "diagnostics", grants: [],
      }),
    }, true, executionAuthority, mounted, new Map(), dynamic, buildSurface,
    async (name, options, args) => ({
      effectiveArgs: await args, toolPart: await processor.ensureToolPart(options.toolCallId, name, args),
    }))
    for (const [name, readOnlyHint] of [["save", false], ["private", true], ["lookup", true], ["render", true]] as const) {
      const tool = dynamicTool({
        description: name, inputSchema: z.object({}),
        async execute() { return { content: [{ type: "text", text: `executed ${name}` }] } },
      })
      setMcpToolAuthorityBinding(tool, { serverID: "render-server", configDigest: "config", toolDigest: name, readOnlyHint })
      if (name === "render") setMcpAppToolBinding(tool, binding("config"))
      prepareMcpTool(name, tool)!.mount()
    }
    const script = await RunScriptTool.init({ resultConsumer: "script" })
    const run = async (allow_mutations?: boolean) => {
      const result = await script.execute({
        allow_mutations,
        code: `
          async function invoke(name) {
            try { return (await tools.call(name, {})).output }
            catch (error) { return error.message }
          }
          const list = tools.unavailable()
          return {
            available: tools.available(), unavailable: list,
            frozen: Object.isFrozen(list) && list.every(item => Object.isFrozen(item)),
            write: await invoke("save"), direct: await invoke("render"), denied: await invoke("private")
          }`,
      }, {
        sessionID: session.id, messageID: assistant.id, callID: Identifier.ascending("call"),
        agent: "work", abort, messages: [], metadata() {}, executionAuthority, executionSurface: buildSurface(),
      })
      return result.metadata.structuredResult
    }
    const read = { name: "read", source: "builtin" }
    const lookup = { name: "lookup", source: "mcp" }
    const save = { name: "save", source: "mcp" }
    const app = { name: "render", source: "mcp", reason: "direct_tool_only" }
    const direct = ["artifact_read", "run_script"].map(name => ({ name, source: "builtin", reason: "direct_tool_only" }))
    const common = {
      frozen: true,
      direct: "Tool 'render' is not bridged inside run_script; invoke 'render' directly as a top-level tool call.",
      denied: "Tool 'private' is denied by the current execution surface",
    }
    expect(await run()).toEqual({
      ...common, available: [read, lookup],
      unavailable: [
        { ...save, reason: "requires_allow_mutations" }, app,
        { name: "edit", source: "builtin", reason: "requires_allow_mutations" }, ...direct,
      ],
      write: "Tool 'save' requires allow_mutations: true inside run_script.",
    })
    expect(await run(true)).toEqual({
      ...common, available: [read, save, lookup, { name: "edit", source: "builtin" }],
      unavailable: [app, ...direct], write: "executed save",
    })
  } })
}, 45_000)

test("runtime schemas describe historical sharing, inbox acceptance, deletion and control result references", async () => {
  expect(Session.Info.shape.share.description).toBe(
    "Historical session-share link metadata retained for storage compatibility. Session sharing is not implemented in this runtime and no route creates or publishes shares.",
  )
  const document = await Server.openapi()
  const inbox = operation(document, "session.inbox.enqueue")
  expect(inbox.value.description).toMatch(/requestID.*idempotent inbox acceptance.*\/message.*\/shell.*messageID/)
  expect(inbox.value.requestBody).toMatchObject({
    content: { "application/json": { schema: { properties: {
      requestID: { description: expect.stringMatching(/Idempotency key for inbox acceptance.*messageID.*\/message.*\/shell/) },
    } } } },
  })
  for (const id of ["panel.message", "panel.message.stream", "gateway.control.message"]) {
    expect(operation(document, id).value.description)
      .toMatch(/control_session_id.*message_id.*tool_result_refs.*assistant text from canonical Session messages/)
  }
  for (const id of ["session.delete", "coding.chat.session.delete"]) {
    expect(operation(document, id).value.description).toContain("retainedProjectMemoryEntries")
  }
  expect(operation(document, "task.delete").value.description).toMatch(/tombstone.*replayable audit graph.*Browser Preview/)
}, 30_000)
