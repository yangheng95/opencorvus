import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import {
  importMcpDiscoveryBatches, isActionableMcpDiscoveryItem, mcpDiscoveryTarget, ptyInputPrefix,
} from "@opencorvus-ai/transport-protocol"
import { commandNames } from "@/cli/command-info"
import { DbCommand } from "@/cli/cmd/db"
import { McpCommand } from "@/cli/cmd/mcp"
import { DefaultServeCommand, ServeCommand } from "@/cli/cmd/serve"
import { FormatError } from "@/cli/error"
import { local } from "@/cli/interactive/i18n"
import { Config } from "@/config/config"
import { ConversationCapability } from "@/conversation/capability"
import { releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineTaskTable } from "@/engine/engine.sql"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "@/engine/task-root-fact-store"
import {
  readTaskRootIngressEvidence, reconcileTaskControlPlane, waitForIngressDeliveryHooksForTest,
} from "@/engine/task-root-ingress-delivery"
import { File } from "@/file"
import { Identifier } from "@/id/id"
import { McpDiscovery } from "@/mcp/discovery"
import { Instance } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { Pty } from "@/pty"
import { PtyHost } from "@/pty/host"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { Session } from "@/session"
import { ProviderActivityRequestTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistNaturalTaskReply } from "./fixture/task-root-reply"

afterEach(resetMemoryDatabase)

for (const [count, sizes] of [[1, [1]], [64, [64]], [65, [64, 1]], [129, [64, 64, 1]]] as const) {
  test("F-86 preserves target order, names and scope for " + count + " selected servers", async () => {
    const candidates = Array.from({ length: count + 1 }, (_, i) => ({
      id: "source." + i, name: "name-" + i, suggestedTargetName: "alias-" + i,
      status: i % 2 ? "importable" : "name_conflict", dismissed: i === count,
    }))
    const requests: McpDiscovery.ImportInput[] = []
    const items = candidates.filter(isActionableMcpDiscoveryItem).map(mcpDiscoveryTarget)
    const result = await importMcpDiscoveryBatches({ items, targetScope: "global" }, async request => {
      requests.push(McpDiscovery.ImportInput.parse(request))
      return McpDiscovery.ImportResult.parse({
        imported: request.items.map(item => ({
          targetID: item.targetID, name: item.targetName, targetScope: request.targetScope,
        })),
        skipped: [],
      })
    }, String)
    expect(requests.map(request => request.items.length)).toEqual([...sizes])
    expect(result.imported).toEqual(Array.from({ length: count }, (_, i) => ({
      targetID: "source." + i, name: (i % 2 ? "name-" : "alias-") + i, targetScope: "global",
    })))
  })
}

test("F-86 returns committed and skipped receipts when a later discovery target changes", async () => {
  await using project = await memoryProject()
  const source = path.join(project.path, ".mcp.json")
  const servers = Object.fromEntries(Array.from({ length: 129 }, (_, i) => ["batch-" + i, { command: "tool-" + i }]))
  const write = () => fs.writeFile(source, JSON.stringify({ mcpServers: servers }))
  await write()
  await Instance.provide({ directory: project.path, fn: async () => {
    const scope = "project" as const
    const probe = { home: project.path, env: {}, projectDir: project.path }
    const report = await McpDiscovery.scan({ scope, probe })
    const items = report.items.filter(isActionableMcpDiscoveryItem).map(mcpDiscoveryTarget)
    expect(items.length).toBe(129)
    items[1]!.targetName = items[0]!.targetName
    servers[items[64]!.targetName] = { command: "changed-command" }
    await write()
    const receipt = await importMcpDiscoveryBatches({ items, targetScope: scope },
      request => McpDiscovery.importItems({ scope, probe, request }),
      error => {
        if (!McpDiscovery.TargetChangedError.isInstance(error)) throw error
        return error.data.code
      })
    expect(receipt.imported).toEqual(items.slice(0, 64).filter((_, i) => i !== 1).map(item => ({
      targetID: item.targetID, name: item.targetName, targetScope: scope,
    })))
    expect(receipt.skipped).toEqual([{
      targetID: items[1]!.targetID, reason: "name_conflict: project MCP server '" + items[0]!.targetName + "' is already reserved",
    }])
    expect(receipt.partial).toEqual({
      message: "discovery_target_changed", failedTargetIDs: items.slice(64, 128).map(item => item.targetID),
      unattemptedTargetIDs: [items[128]!.targetID],
    })
    expect(Object.keys((await Config.getProject()).mcp ?? {}).sort()).toEqual(receipt.imported.map(row => row.name).sort())
  } })
}, 60_000)

test("F-90 diagnostics use the mounted server commands and the full command registry", () => {
  const server = commandNames([DefaultServeCommand, ServeCommand, McpCommand, DbCommand])
  expect([...server].sort()).toEqual(["db", "mcp", "serve"])
  const problem = { name: "ProviderModelNotFoundError", data: { providerID: "demo", modelID: "unknown" } }
  expect(FormatError(problem, server)).toBe([
    local("Model not found: demo/unknown", "未找到模型 demo/unknown"),
    local("Check the provider and model names in opencorvus.jsonc.", "请检查 opencorvus.jsonc 中的服务商和模型名称。"),
  ].join("\n"))
  expect(FormatError(problem)).toContain("opencorvus models")
  expect(FormatError({ name: "MCPFailed", data: { name: "demo" } }, server)).toContain("opencorvus mcp auth")
})

test("F-125 reads both inventories, permits resetting incompatible overrides and validates new assignments", async () => {
  await using project = await memoryProject()
  const root = path.join(project.path, ".opencorvus")
  const skill = path.join(root, "skill", "needs-tool")
  await fs.mkdir(skill, { recursive: true })
  await fs.writeFile(path.join(skill, "SKILL.md"),
    "---\nname: needs-tool\ndescription: Requires an unavailable tool\nrequired_tools: [batch_missing]\n---\nRun.")
  await fs.writeFile(path.join(root, "opencorvus.jsonc"), JSON.stringify({
    primary_assistant_capabilities: {
      chat: { skills: { enabled: ["needs-tool", "removed"] }, mcp_servers: { enabled: ["old-chat"] } },
      work: { skills: { disabled: ["needs-tool"] }, mcp_servers: { disabled: ["old-work"] } },
    },
  }))
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    for (const agent of ["chat", "work"] as const) {
      const settings = await ConversationCapability.settings(agent)
      expect(settings.agent_id).toBe(agent)
      expect(settings.mcp.configured_server_refs).toEqual([])
      expect(settings.skills.items.find(item => item.ref === "needs-tool")).toEqual({
        ref: "needs-tool", source: "incompatible", effective: false, override: agent === "chat" ? "enabled" : "disabled",
      })
      const reset = await ConversationCapability.update(agent, { kind: "skill", ref: "needs-tool", state: "inherit" })
      expect(reset.skills.items.find(item => item.ref === "needs-tool")).toEqual({
        ref: "needs-tool", source: "incompatible", effective: false, override: "inherit",
      })
      const ref = agent === "chat" ? "old-work" : "old-chat"
      await expect(ConversationCapability.update(agent, { kind: "mcp_server", ref, state: "enabled" }))
        .rejects.toMatchObject({ name: "ConversationCapabilityInvalidAssignmentError",
          data: { message: agent + " mcp_servers references an unknown MCP server: " + ref } })
      await expect(ConversationCapability.update(agent, { kind: "skill", ref: "removed", state: "disabled" }))
        .rejects.toMatchObject({ name: "ConversationCapabilityInvalidAssignmentError",
          data: { message: agent + " skills references an uninstalled Skill: removed" } })
    }
    await expect(ConversationCapability.update("chat", { kind: "mcp_server", ref: "old-chat", state: "enabled" }))
      .rejects.toMatchObject({ data: { message: "chat mcp_servers references an unknown MCP server: old-chat" } })
    await expect(ConversationCapability.update("chat", { kind: "skill", ref: "removed", state: "enabled" }))
      .rejects.toMatchObject({ data: { message: "chat skills references an uninstalled Skill: removed" } })
  } })
}, 60_000)

test("F-139 Task recovery records exactly the acknowledged unknown outcome", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const taskID = Identifier.ascending("task")
    const root = await Session.create({ kind: "root", title: "Unknown provider outcome" })
    const session = await Session.create({ kind: "orchestrator", parentID: root.id })
    const ingress = Database.immediateTransaction(db => {
      const now = Date.now()
      db.insert(EngineTaskTable).values({
        id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test",
        product_pillar: "code", title: "Reconciliation", request: "Review outcome", time_created: now,
      }).run()
      return acceptTaskRootIngressInTransaction(db, {
        taskID, executionEpoch: 1, source: "inline", sourceID: Identifier.ascending("call"),
        inlinePayload: { note: "Review outcome" }, semanticTurnLimit: 3, activationLimit: 4, now,
      })
    })
    const ownerOccurrenceID = currentRuntimeOccurrenceID()
    const lease = acquireTaskRootIngressLease({
      ingressID: ingress.id, ownerOccurrenceID, leaseMilliseconds: 120_000, assertControlOwnerInTransaction: () => {},
    })
    if (!lease.acquired) throw new Error("Expected an active ingress lease")
    const { finalMessageID } = await persistNaturalTaskReply({
      projectPath: project.path, orchestratorSessionID: session.id, taskID, wakeID: ingress.id,
      activationID: lease.activationID, predecessorID: lease.predecessorID,
    })
    const requestID = Identifier.ascending("part")
    Database.immediateTransaction(db => {
      db.insert(ProviderActivityRequestTable).values({
        id: requestID, assistant_message_id: finalMessageID, time_created: Date.now(),
      }).run()
      releaseControlLeaseInTransaction(db, {
        target: "task_root_ingress", targetID: ingress.id, leaseID: lease.activationID, ownerOccurrenceID, now: Date.now(),
      })
    })
    await reconcileTaskControlPlane(taskID)
    const interactions = await EngineService.listTaskInteractions(taskID)
    expect(interactions).toMatchObject([{
      status: "pending",
      payload: {
        activity_reconciliation: { request_id: requestID, ingress_id: ingress.id, assistant_message_id: finalMessageID },
        questions: [{ custom: false, options: [{ value: "acknowledge_unknown" }] }],
      },
    }])
    const id = interactions[0]!.id
    const userInput = { surface: "api", text: "Reconcile the operation" }
    const invalid = { name: "QuestionAnswerValidationError", data: { questionNumber: 1, reason: "must be acknowledge_unknown" } }
    await expect(EngineService.rejectInteraction(id, { autoReply: false })).rejects.toMatchObject(invalid)
    await expect(EngineService.rejectUserInteraction(id, { userInput })).rejects.toMatchObject(invalid)
    await expect(EngineService.replyInteraction(id, { autoReply: false, answers: [["other"]] })).rejects.toMatchObject(invalid)
    await expect(EngineService.replyUserInteraction(id, { userInput, answers: [["acknowledge_unknown", "other"]] }))
      .rejects.toMatchObject(invalid)
    const answers = [["acknowledge_unknown"]]
    expect(await EngineService.replyUserInteraction(id, { userInput, answers })).toMatchObject({
      id, status: "answered", response: { answers, user_input: userInput },
    })
    await waitForIngressDeliveryHooksForTest()
    const facts = Database.transaction(db => readTaskRootIngressEvidence(db, ingress))
    expect(facts.activityOutcomes).toEqual([{ id, requestID, outcome: "reconciled_unknown" }])
  } })
}, 60_000)

test("F-183 multilingual input partitions into accepted requests at whole code points", () => {
  const first = "文".repeat(65_535)
  const second = "🌍" + "あ".repeat(65_534)
  const last = "終わり\r"
  let pending = first + second + last
  const chunks: string[] = []
  while (pending) {
    const data = ptyInputPrefix(pending)
    if (!data) throw new Error("Expected a complete input character")
    chunks.push(Pty.Input.parse({ data }).data)
    pending = pending.slice(data.length)
  }
  expect(chunks).toEqual([first, second, last])
})

test("F-183 a prepared terminal exposes its launch subdirectory and retains the owning project", async () => {
  await using project = await memoryProject()
  const cwd = path.join(project.path, "nested")
  await fs.mkdir(cwd)
  await Instance.provide({ directory: project.path, fn: async () => {
    const info = await PtyHost.startPrepared({
      command: { command: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"],
        cwd, directory: project.path, env: process.env },
    })
    if (!info.id) throw new Error("Expected an allocated terminal")
    try {
      expect(info).toMatchObject({ cwd, directory: project.path, status: "running" })
      expect(Pty.get(info.id)).toMatchObject({ id: info.id, cwd, status: "running" })
    } finally {
      await PtyHost.remove({ id: info.id })
    }
  } })
}, 60_000)

test("F-186 status covers index edits reversed on disk, nested deletions, staged and untracked files", async () => {
  await using project = await memoryProject("original\n")
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const tracked = ".opencorvus-test-project-identity"
    await fs.unlink(path.join(project.path, tracked))
    expect(await File.status()).toEqual([{ path: tracked, status: "deleted", added: 0, removed: 1 }])
    await fs.writeFile(path.join(project.path, tracked), "original\n")
    await fs.writeFile(path.join(project.path, "staged.txt"), "staged\n")
    await Vcs.stage({ patch: [
      "diff --git a/" + tracked + " b/" + tracked, "--- a/" + tracked, "+++ b/" + tracked,
      "@@ -1 +1 @@", "-original", "+replaced",
      ...["nested/sub/deleted.txt", "staged.txt"].flatMap(file => [
        "diff --git a/" + file + " b/" + file, "new file mode 100644", "--- /dev/null", "+++ b/" + file,
        "@@ -0,0 +1 @@", "+staged",
      ]), "",
    ].join("\n") })
    await fs.writeFile(path.join(project.path, "fresh.txt"), "one\ntwo\n")
    expect(await File.status()).toEqual([
      { path: tracked, status: "modified", added: 0, removed: 0 },
      { path: "fresh.txt", status: "added", added: 2, removed: 0 },
      { path: "nested/sub/deleted.txt", status: "deleted", added: 0, removed: 0 },
      { path: "staged.txt", status: "added", added: 1, removed: 0 },
    ])
  } })
}, 60_000)
