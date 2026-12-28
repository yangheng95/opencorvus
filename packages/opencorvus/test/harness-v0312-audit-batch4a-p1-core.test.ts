import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { parse as parseConfig } from "jsonc-parser"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { ConversationCapability } from "@/conversation/capability"
import { controlLeaseAuthorityInTransaction, releaseControlLeaseInTransaction } from "@/engine/control-lease"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import {
  acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease, assertTaskRootActivationLeaseFenceInTransaction,
  projectTaskRootIngress, renewTaskRootIngressLease,
} from "@/engine/task-root-fact-store"
import { TestHooks, waitForIngressDeliveryHooksForTest } from "@/engine/task-root-ingress-delivery"
import { latestTaskIngressFrontierInTransaction } from "@/engine/task-stop-fence"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { McpAuth } from "@/mcp/auth"
import { McpDiscovery } from "@/mcp/discovery"
import { Orchestrator } from "@/orchestrator/agent"
import { awaitTaskMessageProtocolBridgeIdle, ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { ExecutionCancellationError } from "@/session/prompt/cancellation"
import { SessionSummary } from "@/session/summary"
import { defaultSkillRefFromName } from "@/skill/default-skill-ref"
import { SkillMount } from "@/skill/mounts"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import { Snapshot } from "@/snapshot"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import type { SavedSnapshotFileDiff } from "@/snapshot/types"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import { configurePermissionProject, registerFixtureModel, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { assistantOccurrence } from "./fixture/mcp-app"
import { snapshotStep } from "./fixture/snapshot-step"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const model = { providerID: "local-batch4a", modelID: "session-prompt-owner-model" }

test.each([false, true])("F-05 saves each committed tool batch once with snapshot=%p", async snapshot => {
  await using project = await memoryProject()
  const directory = project.path
  const file = "review.txt"
  const provider = startControlledStreamingProvider({
    autoRelease: true,
    promptToolCalls: [
      { id: "create", name: "write", arguments: { filePath: file, content: "first\n" } },
      { id: "modify", name: "edit", arguments: { filePath: file, oldString: "first", newString: "second" } },
      { id: "patch", name: "apply_patch", arguments: {
        patchText: "*** Begin Patch\n*** Update File: review.txt\n@@\n second\n+third\n*** End Patch",
      } },
    ],
  })
  const expected: SavedSnapshotFileDiff[] = [
    { file, before: "", after: "first\n", status: "added", comparisonKind: "text", additions: 1, deletions: 0 },
    { file, before: "first\n", after: "second\n", status: "modified", comparisonKind: "text", additions: 1, deletions: 1 },
    { file, before: "second\n", after: "second\nthird\n", status: "modified", comparisonKind: "text", additions: 1, deletions: 0 },
  ]
  try {
    await configurePermissionProject(directory, model, provider.apiURL)
    const sessionID = await Instance.provide({ directory, fn: async () => {
      await Config.updateProjectPatch({ snapshot, permission_mode: "full_access" })
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Recorded mutations" })
      await SessionHarnessDriver.open(sessionID).submit({
        type: "user_turn", text: "Create and revise review.txt.", agent: "coding", model, wait: true,
      })
      const records = await FileCheckpoints.list(sessionID)
      expect(records.map(row => row.tool)).toEqual(["write", "edit", "apply_patch"])
      const messages = await Session.messages({ sessionID })
      expect(messages.flatMap(msg => msg.parts.filter(part => part.type === "patch"))).toHaveLength(snapshot ? 3 : 0)
      expect(await SessionSummary.readDiff(sessionID)).toEqual(expected)
      expect((await Session.get(sessionID)).summary).toEqual({ additions: 3, deletions: 1, files: 1 })
      await fs.writeFile(path.join(directory, file), "unrelated later revision\n")
      const user = messages.find(msg => msg.info.role === "user")!
      expect(await SessionSummary.diff({ sessionID, messageID: user.info.id })).toEqual(expected)
      for (const [messageID, group] of Map.groupBy(records, record => record.messageID)) {
        expect(await SessionSummary.diff({ sessionID, messageID })).toEqual(group.map(row => expected[records.indexOf(row)]))
      }
      return sessionID
    } })
    await Instance.disposeAll()
    await Instance.provide({ directory, fn: async () => {
      expect(await SessionSummary.diff({ sessionID })).toEqual(expected)
    } })
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("F-05 checkpoint-only evidence distinguishes empty files, deletions, binary data and missing bytes", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant } = await assistantOccurrence()
    const sessionID = session.id
    const file = (name: string) => path.join(project.path, name)
    await FileCheckpoints.record({
      sessionID, messageID: assistant.id, tool: "apply_patch",
      files: [
        { filePath: file("empty"), existedBefore: false, afterBytes: Buffer.alloc(0), afterMode: 0o644 },
        { filePath: file("removed"), existedBefore: true, beforeBytes: Buffer.from("prior\n") },
        { filePath: file("binary"), existedBefore: false, afterBytes: Buffer.from([0, 255]), afterMode: 0o644 },
        { filePath: file("partial"), existedBefore: true, afterBytes: Buffer.from("updated"), afterMode: 0o644 },
      ],
    })
    await SessionSummary.summarize({ sessionID })
    const saved = await SessionSummary.readDiff(sessionID)
    expect(saved).toMatchObject([
      { file: "empty", status: "added", before: "", after: "", comparisonKind: "text" },
      { file: "removed", status: "deleted", before: "prior\n", after: "", deletions: 1, comparisonKind: "text" },
      { file: "binary", status: "added", comparisonKind: "binary" },
      { file: "partial", status: "modified", comparisonKind: "unknown" },
    ])
    expect(await SessionSummary.diff({ sessionID, messageID: assistant.parentID })).toEqual(saved)
  } })
}, 30_000)

test("F-05 the patch owns its batch paths while ignored files retain checkpoint evidence", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { session, assistant } = await assistantOccurrence()
    const sessionID = session.id
    const messageID = assistant.id
    const tracked = path.join(project.path, "tracked.txt")
    const ignored = path.join(project.path, "ignored.txt")
    await fs.appendFile(path.join(project.path, ".gitignore"), "\nignored.txt\n")
    await fs.writeFile(tracked, "baseline")
    const start = await Snapshot.trackRequired()
    await fs.writeFile(tracked, "committed")
    await fs.writeFile(ignored, "only checkpoint")
    await FileCheckpoints.record({ sessionID, messageID, tool: "apply_patch", files: [
      { filePath: tracked, existedBefore: true, beforeBytes: Buffer.from("intermediate"), afterBytes: Buffer.from("committed"), afterMode: 0o644 },
      { filePath: ignored, existedBefore: false, afterBytes: Buffer.from("only checkpoint"), afterMode: 0o644 },
    ] })
    for (const part of await snapshotStep(sessionID, messageID, start)) await Session.updatePart(part)
    await SessionSummary.summarize({ sessionID })
    const saved = await SessionSummary.readDiff(sessionID)
    expect(saved.map(row => [row.file, row.before, row.after])).toEqual([
      ["ignored.txt", "", "only checkpoint"], ["tracked.txt", "baseline", "committed"],
    ])
    expect(await SessionSummary.diff({ sessionID, messageID })).toEqual(saved)
  } })
}, 60_000)

function definition(name: string, body = "Use the attached resources.") {
  return "---\nname: " + name + "\ndescription: Review attached resources\n---\n" + body + "\n"
}

test("F-11 uses complete external roots and one effective policy for settings and disclosure", async () => {
  await using project = await memoryProject()
  const name = "batch-external"
  const conflict = "batch-divergent"
  for (const ecosystem of [".agents", ".codex"]) {
    for (const skill of [name, conflict]) {
      const root = path.join(project.path, ecosystem, "skills", "collection", skill)
      await fs.mkdir(path.join(root, "examples", "nested"), { recursive: true })
      await fs.writeFile(path.join(root, "SKILL.md"), definition(skill))
      await fs.writeFile(path.join(root, "examples", "nested", "SKILL.md"), definition("batch-resource"))
      await fs.writeFile(path.join(root, "asset.txt"), skill === name ? "identical" : ecosystem)
    }
  }
  await Instance.provide({ directory: project.path, fn: async () => {
    const installed = async () => (await SkillManager.installed()).filter(item => item.name.startsWith("batch-"))
    const location = (ecosystem: string, skill: string) =>
      path.join(project.path, ecosystem, "skills", "collection", skill, "SKILL.md")
    expect(await installed()).toMatchObject([{
      name, policy: "deny", recommended_policy: "deny", trust: "external",
      location: location(".agents", name), merged_locations: [location(".codex", name)],
    }])
    expect((await Skill.warnings()).filter(issue => issue.kind === "duplicate_external_skill")).toMatchObject([{
      skillName: conflict, locations: [location(".agents", conflict), location(".codex", conflict)],
    }])
    const settings = async () => (await ConversationCapability.settings("work")).skills.items.find(item => item.ref === name)
    expect(await settings()).toMatchObject({ effective: false, source: "policy_denied" })
    const session = await Session.create({ kind: "assistant", title: "Skill owners" })
    const view = async (agentID: string) => {
      const { snapshot } = await RuntimeCapabilityCatalog.snapshot({
        sessionID: session.id, config: await Config.get(), agentID, executionToolIDs: ["skill"], permission: [],
      })
      return snapshot.views.find(row => row.descriptor_ref.kind === "skill" && row.descriptor_ref.local_ref === name)
    }
    expect(await view("work")).toMatchObject({ availability: "denied", next_owner: { kind: "unavailable" } })
    const defaultSkillRef = defaultSkillRefFromName(name)
    const mounted = (matrix: SkillMount.Matrix) => matrix.matrix.flatMap(row =>
      row.grants.filter(grant => grant.ref === defaultSkillRef && grant.effective))
    const denied = mounted(await SkillMount.mountDefaultSkillToSquad({ defaultSkillRef, override: true }))
    expect(denied.length).toBeGreaterThan(0)
    expect(denied.map(grant => grant.reason)).toEqual(denied.map(() => "permission_denied"))
    await Config.updateProjectPatch({ skill_policy: { "batch-*": "deny", [name]: "allow" } })
    expect(mounted(await SkillMount.matrix()).map(grant => grant.enabled)).toEqual(denied.map(() => true))
    expect(await installed()).toMatchObject([{ name, policy: "allow", recommended_policy: "deny" }])
    expect(await settings()).toMatchObject({ effective: true, source: "default_inherited" })
    for (const agent of ["work", "chat"]) {
      expect(await view(agent)).toMatchObject({
        availability: "installed_unbound", next_owner: { kind: "open_settings", target: agent + ".capability.skills" },
      })
    }
    expect(await view("coding")).toMatchObject({ availability: "unavailable", next_owner: { kind: "unavailable" } })
  } })
}, 60_000)

test("F-117 standalone imports create once and a complete replacement owns the entire resource tree", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const name = "batch-resources"
    const bundle = (version: string) => [
      { path: "SKILL.md", content: definition(name, version) },
      { path: "scripts/run.sh", content: "echo " + version },
      { path: "references/guide.md", content: "Guide " + version },
      { path: "assets/sample.txt", content: "Asset " + version },
    ]
    const installed = await SkillManager.importFile({ files: bundle("one"), policy: "allow" })
    const target = path.dirname(installed.source)
    const contents = () => Promise.all(bundle("one").map(file => fs.readFile(path.join(target, file.path), "utf8")))
    const app = Server.App()
    for (const input of [{ content: definition(name, "partial") }, { files: [bundle("partial")[0]!] }]) {
      const response = await app.request("/skill/import-file?directory=" + encodeURIComponent(project.path), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, policy: "deny" }),
      })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ name: "SkillOwnershipError", data: { target } })
      expect(await contents()).toEqual(bundle("one").map(file => file.content))
      expect((await Config.getProject()).skill_policy?.[name]).toBe("allow")
    }
    const fresh = await SkillManager.importFile({ content: definition("batch-fresh") })
    expect(await fs.readFile(fresh.source, "utf8")).toBe(definition("batch-fresh"))
    await SkillManager.importFile({ files: bundle("two") })
    expect(await contents()).toEqual(bundle("two").map(file => file.content))
  } })
}, 60_000)

test("F-79 admits credentials only into the selected project's store and keeps global references redacted", async () => {
  await using project = await memoryProject()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 404 }) })
  const url = server.url.origin
  const secret = "synthetic-batch4a-value"
  const prior = process.env.BATCH4A_TEST_REFERENCE
  process.env.BATCH4A_TEST_REFERENCE = "synthetic-reference"
  const probe = { home: project.path, projectDir: project.path, env: process.env }
  try {
    await fs.writeFile(path.join(project.path, ".claude.json"), JSON.stringify({ mcpServers: {
      batch_static: { url: url + "/one", headers: { Authorization: "Bearer " + secret } },
      batch_multi: { url: url + "/two", headers: { Authorization: "Bearer " + secret, "X-API-Key": "synthetic-second" } },
      batch_free: { url: url + "/free" },
      batch_ref: { url: url + "/env", headers: { Authorization: "Bearer {env:BATCH4A_TEST_REFERENCE}" } },
    } }))
    await Instance.provide({ directory: project.path, fn: async () => {
      const report = await McpDiscovery.scan({ scope: "global", probe })
      const item = (name: string) => report.items.find(row => row.name === name)!
      const credential = item("batch_static")
      expect(credential).toMatchObject({ status: "unsupported", reason: expect.stringContaining("Global MCP") })
      expect(item("batch_multi")).toMatchObject({ status: "unsupported", reason: expect.stringContaining("X-API-Key") })
      const global = await McpDiscovery.importItems({
        scope: "global", probe,
        request: { items: [credential, item("batch_free"), item("batch_ref")].map(row => ({ targetID: row.id })) },
      })
      expect(global).toEqual({
        imported: ["batch_free", "batch_ref"].map(name => ({ name, targetID: item(name).id, targetScope: "global" })),
        skipped: [{ targetID: credential.id, reason: credential.reason! }],
      })
      const config = await Server.App().request("/global/config")
      expect(config.status).toBe(200)
      expect(await config.json()).toMatchObject({ mcp: {
        batch_free: { type: "remote", url: url + "/free" },
        batch_ref: { headers: { Authorization: "<redacted>" } },
      } })
      const items = [{ targetID: credential.id }]
      const forced = await McpDiscovery.importItems({ scope: "project", probe, request: { items, targetScope: "global" } })
      expect(forced.skipped).toEqual(global.skipped)
      const writable: { mcp: Record<string, unknown> } = parseConfig(
        await fs.readFile(path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME), "utf8"),
      )
      expect(Object.keys(writable.mcp).filter(name => name.startsWith("batch_")).sort()).toEqual(["batch_free", "batch_ref"])
      expect(writable.mcp.batch_ref).toMatchObject({ headers: { Authorization: "Bearer {env:BATCH4A_TEST_REFERENCE}" } })
      const imported = await McpDiscovery.importItems({ scope: "project", probe, request: { items, targetScope: "project" } })
      expect(imported.imported).toEqual([{ targetID: credential.id, name: credential.name, targetScope: "project" }])
      const key = McpAuth.scopedKey({ projectID: Instance.project.id, mcpName: credential.name })
      try {
        expect((await McpAuth.get(key))?.staticCredential?.secret).toBe(secret)
        expect((await Config.getProject()).mcp?.batch_static).toMatchObject({
          type: "remote", credential: { type: "bearer" }, oauth: false,
        })
      } finally {
        await McpAuth.remove(key)
      }
    } })
  } finally {
    await server.stop(true)
    await updateGlobalConfigPatchAtomic(() => ({ mcp: { batch_free: null, batch_ref: null } }))
    if (prior === undefined) delete process.env.BATCH4A_TEST_REFERENCE
    else process.env.BATCH4A_TEST_REFERENCE = prior
  }
}, 60_000)

function requestStop(taskID: string, reason: string) {
  return Database.immediateTransaction(db => {
    const { epoch, sequence } = latestTaskIngressFrontierInTransaction(db, taskID)
    const boundary = { stopped_through_epoch: epoch, stopped_through_sequence: sequence }
    const requestID = Identifier.ascending("artifact")
    const event = EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
      taskID, actor: "user", surface: "api", reason, summary: reason, ...boundary,
    }, { source: "task.cancel", correlationID: requestID })
    return { taskID, requestID, requestEventID: event.id, boundary, reason }
  })
}

function settleStop(wave: ReturnType<typeof requestStop>, ingressID: string) {
  Database.immediateTransaction(db => {
    const current = controlLeaseAuthorityInTransaction(db, "task_root_ingress", ingressID)!
    releaseControlLeaseInTransaction(db, {
      target: "task_root_ingress", targetID: ingressID, leaseID: current.lease.id,
      ownerOccurrenceID: current.lease.owner_occurrence_id, now: Date.now(),
    })
    EngineProtocol.emitInTransaction(Event.TaskStopSettled, {
      taskID: wave.taskID, ...wave.boundary, reason: wave.reason, summary: "Stopped",
    }, { source: "task.cancel", causationID: wave.requestEventID, correlationID: wave.requestID })
  })
}

test("F-83 a pending stop reaches live renewal while another project's lease stays writable", async () => {
  await using target = await memoryProject("batch-stop")
  await using peer = await memoryProject("batch-peer")
  const independent = await Instance.provide({ directory: peer.path, fn: async () => {
    const taskID = Identifier.ascending("task")
    const root = await Session.create({ kind: "root", title: "Peer" })
    const ingress = Database.immediateTransaction(db => {
      db.insert(EngineTaskTable).values({
        id: taskID, project_id: Instance.project.id, session_id: root.id, source: "test",
        product_pillar: "code", title: "Peer", request: "Proceed", time_created: Date.now(),
      }).run()
      return acceptTaskRootIngressInTransaction(db, {
        taskID, executionEpoch: 1, source: "inline", sourceID: "peer", inlinePayload: { command: "continue" },
        semanticTurnLimit: 3, activationLimit: 4, now: Date.now(),
      })
    })
    const lease = acquireTaskRootIngressLease({
      ingressID: ingress.id, ownerOccurrenceID: "peer", leaseMilliseconds: 60_000,
      assertControlOwnerInTransaction: () => undefined,
    })
    if (!lease.acquired) throw new Error("Expected an independent peer lease")
    return { taskID, activationID: lease.activationID, ingressID: ingress.id }
  } })
  await registerFixtureModel(target.path, model)
  await Instance.provide({ directory: target.path, fn: async () => {
    using timing = TestHooks.replaceLeaseTiming({ leaseMilliseconds: 30_000, renewalMilliseconds: 50 })
    let observed: unknown
    let expected: { taskID: string; wakeID: string; causationEventID: string } | undefined
    using runner = TestHooks.replaceTaskIngressRunner({
      runner: async ({ taskID, signal, wakeID }) => {
        if (!signal || !wakeID) throw new Error("Expected the activation's own cancellation signal")
        const wave = requestStop(taskID, "Stop during renewal")
        expected = { taskID, wakeID, causationEventID: wave.requestEventID }
        const end = AbortSignal.any([signal, AbortSignal.timeout(5_000)])
        if (!end.aborted) await new Promise<void>(resolve => end.addEventListener("abort", () => resolve(), { once: true }))
        observed = end.reason
      },
    })
    await EngineService.createTask({
      requestID: Identifier.ascending("artifact"), title: "Renewal", request: "Review this project",
      productPillar: "work", model: model.providerID + "/" + model.modelID, promptProfile: "base",
    }, { actor: "user" })
    await waitForIngressDeliveryHooksForTest()
    expect(observed).toBeInstanceOf(ExecutionCancellationError)
    expect(observed).toMatchObject({ message: "Stop during renewal", origin: expected })
  } })
  await Instance.provide({ directory: peer.path, fn: async () => {
    const expiresAt = renewTaskRootIngressLease({ ...independent, ownerOccurrenceID: "peer", leaseMilliseconds: 60_000 })
    expect(Database.transaction(db => assertTaskRootActivationLeaseFenceInTransaction(db, {
      activationID: independent.activationID, now: Date.now(),
    }))).toEqual({ taskID: independent.taskID, ingressID: independent.ingressID, ownerOccurrenceID: "peer", expiresAt })
  } })
}, 60_000)

test("F-83 a settled stop fences the original occurrence across renewal, restart and a second stop", async () => {
  await using project = await memoryProject()
  await registerFixtureModel(project.path, model)
  await Instance.provide({ directory: project.path, fn: async () => {
    ensureTaskMessageProtocolBridge()
    let original: {
      taskID: string; ingressID: string; ownerOccurrenceID: string; activationID: string
      sessionID: string; inputMessageID: string; wave: ReturnType<typeof requestStop>
    } | undefined
    using runner = TestHooks.replaceTaskIngressRunner({
      runner: async input => {
        const { taskID, signal, activationID, wakeID, predecessorID, event } = input
        if (!activationID || !wakeID) throw new Error("Expected the live ingress and activation")
        const create = SessionProcessor.create
        // Deliver the stop after admission, before the processor's first mutation.
        using arrival = spyOn(SessionProcessor, "create").mockImplementation(call => {
          if (call.assistantMessage.activationID !== activationID) return create(call)
          const ownerOccurrenceID = Database.use(db =>
            controlLeaseAuthorityInTransaction(db, "task_root_ingress", wakeID)!.lease.owner_occurrence_id)
          const wave = requestStop(taskID, "Stop this review")
          original = {
            taskID, ingressID: wakeID, ownerOccurrenceID, activationID, wave,
            sessionID: call.sessionID, inputMessageID: call.assistantMessage.parentID,
          }
          settleStop(wave, wakeID)
          Database.transaction(db => assertTaskRootActivationLeaseFenceInTransaction(db, { activationID, now: Date.now() }))
          return create(call)
        })
        return { finalMessageID: await Orchestrator.processTask(taskID, event, signal, wakeID, activationID, predecessorID) }
      },
    })
    await EngineService.createTask({
      requestID: Identifier.ascending("artifact"), title: "Stop wave", request: "Review this project",
      productPillar: "work", model: model.providerID + "/" + model.modelID, promptProfile: "base",
    }, { actor: "user" })
    await waitForIngressDeliveryHooksForTest()
    await awaitTaskMessageProtocolBridgeIdle()
    if (!original) throw new Error("Expected an active Task-root processor")
    const { activationID, taskID, ingressID, ownerOccurrenceID, sessionID, inputMessageID, wave } = original
    expect(ProtocolStore.latestSessionOccurrenceEvent(sessionID, "agent.execution.lifecycle", inputMessageID)?.payload)
      .toMatchObject({ inputMessageID, status: { type: "terminal", reason: "aborted", error: wave.reason } })
    expect(projectTaskRootIngress(ingressID, Date.now())).toEqual({ state: "terminal_inapplicable", boundary: "stopped" })
    const next = Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
      taskID, executionEpoch: "current", source: "inline", sourceID: "follow-up", inlinePayload: { command: "continue" },
      semanticTurnLimit: 3, activationLimit: 4, now: Date.now(),
    }))
    const lease = acquireTaskRootIngressLease({
      ingressID: next.id, ownerOccurrenceID: "follow-up", leaseMilliseconds: 30_000,
      assertControlOwnerInTransaction: () => undefined,
    })
    if (!lease.acquired) throw new Error("Expected follow-up ownership")
    expect(Database.transaction(db => assertTaskRootActivationLeaseFenceInTransaction(db, {
      activationID: lease.activationID, now: Date.now(),
    }))).toMatchObject({ ingressID: next.id, taskID, ownerOccurrenceID: "follow-up" })
    const later = requestStop(taskID, "Stop the follow-up")
    expect(() => renewTaskRootIngressLease({
      ingressID: next.id, activationID: lease.activationID, ownerOccurrenceID: "follow-up", leaseMilliseconds: 30_000,
    })).toThrow(ExecutionCancellationError)
    settleStop(later, next.id)
    await Database.awaitEffectIdle(30_000)
    Database.close()
    let failure: unknown
    try {
      renewTaskRootIngressLease({ ingressID, activationID, ownerOccurrenceID, leaseMilliseconds: 30_000 })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(ExecutionCancellationError)
    expect(Message.fromError(failure, { providerID: model.providerID })).toMatchObject({
      name: "MessageAbortedError",
      data: { message: wave.reason, cancellation: {
        taskID, wakeID: ingressID, actor: "user", source: "task.cancel", surface: "api",
        requestID: wave.requestID, reason: wave.reason, causationEventID: wave.requestEventID,
      } },
    })
  } })
}, 60_000)
