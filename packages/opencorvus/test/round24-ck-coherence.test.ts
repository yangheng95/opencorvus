import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { writeExpertSquadPackage } from "@opencorvus-ai/sdk/expert-squad-authoring"
import { ExpertSquadRegistry } from "@/expert-squad/registry"
import { Command } from "@/command"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { getPluginName, loadPlugin } from "@/config/plugins"
import { EngineTaskTable } from "@/engine/engine.sql"
import { listMailbox } from "@/engine/mailbox"
import { ExpertSquadPackageLocations } from "@/expert-squad/locations"
import { pendingUninstall, uninstallPackage } from "@/expert-squad/manager/uninstall"
import { Identifier } from "@/id/id"
import { McpRuntimeNameCollisionError } from "@/mcp/contracts"
import { state } from "@/mcp/instance-state"
import { refreshConnectionCapabilityInventory } from "@/mcp/inventory"
import { add } from "@/mcp/project-connections"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { GlobalMemoryRoutes } from "@/server/routes/global-memory"
import { Memory } from "@/memory"
import { MissionExecutionWakeNotOpenedError } from "@/mission/execution-closure"
import { ensureMissionSession, listGlobalMissionProcessRecoveryCandidates } from "@/mission/session"
import { pluginFileKind, readPluginManifest } from "@/plugin/host/contracts"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { AutomationService } from "@/scheduler/automation-service"
import { createDelayedSessionWake } from "@/scheduler/delayed-wake-schedule"
import { replacePackageReferences } from "@/server/routes/squad-route-operations"
import { Session } from "@/session"
import { SessionCommand } from "@/session/command-exec"
import { Message } from "@/session/message"
import { SessionRewind } from "@/session/rewind"
import { writeMessageContent } from "@/session/message-bundle"
import { MessageTable, SessionInboxEventTable } from "@/session/session.sql"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { SnapshotIntegrityError } from "@/snapshot/errors"
import { withRevertJournal } from "@/snapshot/revert-journal"
import { Database, eq, sql } from "@/storage/db"
import { fileMutations } from "@/tool/file-mutations"
import { controlledProviderDefinition } from "./fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function projectTest(name: string, run: (root: string, scratch: string) => Promise<void>) {
  test(name, async () => {
    await using project = await memoryDirectory()
    await using scratch = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: () => run(project.path, scratch.path) })
  }, 60_000)
}

const model = { providerID: "ck-contract", modelID: "local" }
function user(sessionID: string, id = Identifier.ascending("message")) {
  return Session.updateMessage({
    id, sessionID, role: "user", author: "user", agent: "coding", model, time: { created: Date.now() },
  })
}

function assistant(sessionID: string, parentID: string): Message.Assistant {
  return {
    id: Identifier.ascending("message"), sessionID, parentID, role: "assistant", author: "agent",
    agent: "coding", ...model, time: { created: Date.now() }, cost: 0,
    path: { cwd: Instance.directory, root: Instance.directory },
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  }
}

projectTest("CK-02 nonrecursive rollback retains a racing writer and releases the empty parent", async root => {
  const journal = fileMutations({
    ...fs,
    async rmdir(dir: string) {
      if (path.basename(dir) === "busy") await fs.writeFile(path.join(dir, "new"), "independent")
      await fs.rmdir(dir)
    },
  }, { sessionID: "ses_rollback", messageID: "msg_rollback", abort: new AbortController().signal })
  const base = path.join(root, "owned")
  for (const name of ["busy", "empty"]) await journal.ensureParentDir(path.join(base, name, "file"))
  const failure = new Error("cancelled publication")
  await expect(journal.rollback(failure)).rejects.toBe(failure)
  expect(await fs.readdir(base)).toEqual(["busy"])
  expect(await fs.readFile(path.join(base, "busy", "new"), "utf8")).toBe("independent")
})

projectTest("CK-04 terminal delay failure retires its published wake and keeps the unrelated delivery", async () => {
  const { id: sessionID } = await Session.create({ kind: "root", title: "Delayed wake" })
  const parent = await user(sessionID)
  const message = assistant(sessionID, parent.id)
  await Session.updateMessage(message)
  const toolPartID = Identifier.ascending("part")
  const toolCallID = Identifier.ascending("call")
  await Session.updatePart({
    id: toolPartID, sessionID, messageID: message.id, type: "tool", callID: toolCallID, tool: "wait",
    state: { status: "running", input: { duration_ms: 1, reason: "review" }, time: { start: Date.now() } },
  })
  const delay = await createDelayedSessionWake({
    name: "review", projectId: Instance.project.id, sessionId: sessionID, durationMs: 1, prompt: "review",
    occurrence: { sessionID, messageID: message.id, toolPartID, toolCallID },
  })
  const now = delay.nextRun + 1
  const owner = "ck-delay-owner"
  const job = AutomationService.TestHooks.claim(delay.id, owner, now)!
  let persisted = ""
  using wake = AutomationService.TestHooks.installWakeExecutor(async input => {
    persisted = input.messageID!
    await Session.updateMessage({
      id: persisted, sessionID, role: "user", author: "orchestrator", agent: "coding", model,
      time: { created: now }, pendingDelivery: true, extra: { wake_reason: input.reason },
    })
    throw new MissionExecutionWakeNotOpenedError({ missionID: "closed", sessionID, message: "opening retired" })
  })
  const other = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "coding",
    model, time: { created: now }, pendingDelivery: true,
  })
  await expect(AutomationService.TestHooks.executeWithRuntimeSettlement(job, owner, now)).rejects.toThrow("opening retired")
  const status = (id: string) => Database.use(db => db.select({
    delivery: sql<string>`CASE WHEN json_extract(${MessageTable.data}, '$.pendingDelivery') = 1 THEN 'pending' ELSE 'retired' END`,
  }).from(MessageTable).where(eq(MessageTable.id, id)).get()?.delivery)
  expect([status(persisted), status(other.id)]).toEqual(["retired", "pending"])
})

projectTest("CK-05 local recovery pages stay in the owning execution directory", async (root, sibling) => {
  const scopeProjectID = Instance.project.id
  await Project.addSandbox(scopeProjectID, sibling)
  for (const [missionID, directory] of [["primary", root], ["sibling", sibling]] as const) {
    const session = await ensureMissionSession({ missionID, defaultCwd: directory, productPillar: "work", heldExpertSquadIDs: ["base"] })
    await Session.updateMessage(assistant(session.id, (await user(session.id)).id))
  }
  for (const directory of [root, sibling]) {
    const page = listGlobalMissionProcessRecoveryCandidates({ scopeProjectID, directory, limit: 10 })
    expect(page.map(row => row.directory)).toEqual([directory])
  }
  expect(listGlobalMissionProcessRecoveryCandidates({ limit: 10 }).map(row => row.directory).sort()).toEqual([root, sibling].sort())
})

projectTest("CK-06 only exact admissions in the current Mission opening are recoverable", async root => {
  const now = Date.now()
  const expected: string[] = []
  for (const kind of ["exact", "prefix", "previous"]) {
    const session = await ensureMissionSession({ missionID: kind, defaultCwd: root, productPillar: "work", heldExpertSquadIDs: ["base"] })
    const message = await user(session.id)
    if (kind === "exact") expected.push(session.id)
    Database.immediateTransaction(db => {
      for (const [index, type] of ["mission.execution.opened", "mission.execution.closed", "mission.execution.opened"].entries()) {
        db.insert(ProtocolEventTable).values({
          kind: "event", type, aggregate_type: "session", aggregate_id: session.id,
          seq: index + 1, emitted_at: now + index * 10, source: "mission", payload: {},
        }).run()
      }
      db.insert(SessionInboxEventTable).values({
        session_id: session.id, id: crypto.randomUUID(), seq: 1, kind: "admitted",
        payload: { admittedMessageIDs: ["msg_peer", kind === "prefix" ? message.id + "1" : message.id] },
        time_created: now + (kind === "previous" ? 5 : 25),
      }).run()
    })
  }
  expect(listGlobalMissionProcessRecoveryCandidates({ limit: 10 }).map(row => row.sessionID)).toEqual(expected)
})

projectTest("CK-07 command lookup, prompt and rejection all observe arrival order", async () => {
  await Config.updateProjectPatch({
    model: "ck-contract/local", provider: { "ck-contract": controlledProviderDefinition("local", "http://127.0.0.1:1/v1") },
    command: { slow: { template: "A" }, fast: { template: "B" } },
  })
  const { id: sessionID } = await Session.create({ kind: "assistant", title: "Ordered commands" })
  const order: string[] = []
  const lookup = Command.get
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  using get = spyOn(Command, "get").mockImplementation(async (command, id) => {
    if (command === "slow") {
      started.resolve()
      await release.promise
    }
    order.push(command)
    return lookup(command, id)
  })
  const execute = (command: string) => SessionCommand.command({ command, arguments: "", sessionID }, async input => {
    order.push(input.parts.map(part => part.type === "text" ? part.text : "").join(""))
    return { info: await user(sessionID), parts: [] }
  })
  const first = execute("slow")
  await started.promise
  const second = execute("fast")
  await Promise.resolve()
  release.resolve()
  await Promise.all([first, second])
  const failed = expect(execute("ck-unknown")).rejects.toThrow("Command not found")
  await Promise.all([failed, execute("fast")])
  expect(order).toEqual(["slow", "A", "fast", "B", "ck-unknown", "fast", "B"])
})

projectTest("CK-08 a held global squad rejects uninstall with its profile and package intact", async projectDirectory => {
  const location = ExpertSquadPackageLocations.global()
  const id = "ck-held-team"
  const root = path.join(location.packagesRoot, "custom", id)
  const prior = (await Config.getGlobal()).prompt_profile.active
  try {
    await writeExpertSquadPackage({ directory: root, definition: {
      manifest: {
        schema_version: 2, namespace: "custom", id, label: "Held", version: "2026.12.27.1",
        description: "Mission dependency", product_pillars: ["work"], readme: "README.md",
        selector: { summary: "Team", selection_guidance: "Use for review", instructions: "selector.md" },
        capability_sets: {},
        capability_projection: {
          scheduler: { base_role: "orchestrator", capability_refs: [] }, agents: {}, virtual_workflows: {},
        },
      },
      files: { "README.md": "# Held team", "selector.md": "# Review" },
    } })
    await ExpertSquadRegistry.invalidateAvailable()
    await updateGlobalConfigPatchAtomic(() => ({ prompt_profile: { active: id } }))
    await Session.create({
      kind: "mission", title: "Held",
      metadata: { mission: { id: "held", channelKey: "mission:held", cwd: projectDirectory, productPillar: "work", visibleExpertSquadIDs: [id] } },
    })
    const input = { id, projectDirectory, installationScope: "global" } as const
    const migrate = () => replacePackageReferences({ ...input, replacementID: "base" })
    await expect(uninstallPackage({ ...input, beforeRemove: migrate })).rejects.toThrow("Mission(s) held")
    await expect(migrate()).rejects.toThrow("Mission(s) held")
    expect({
      active: (await Config.getGlobal()).prompt_profile.active,
      phase: (await pendingUninstall(location, id))?.phase ?? "ready",
      readme: await fs.readFile(path.join(root, "README.md"), "utf8"),
    }).toEqual({ active: id, phase: "ready", readme: "# Held team" })
  } finally {
    await updateGlobalConfigPatchAtomic(() => ({ prompt_profile: { active: prior } }))
    await fs.rm(root, { recursive: true, force: true })
    await ExpertSquadRegistry.invalidateAvailable()
  }
})

projectTest("CK-09 direct add and live refresh reject the same cross-server runtime name", async () => {
  const server = (initial: string, next = initial) => ({
    type: "local" as const,
    command: [process.execPath, "-e", `
      import { createInterface } from "node:readline"
      let count = 0
      createInterface({ input: process.stdin }).on("line", line => {
        const { id, method, params } = JSON.parse(line)
        if (id === undefined) return
        const result = method === "initialize"
          ? { protocolVersion: params.protocolVersion, serverInfo: { name: "contract", version: "1" }, capabilities: { tools: {} } }
          : { tools: [{ name: count++ === 0 ? ${JSON.stringify(initial)} : ${JSON.stringify(next)}, inputSchema: { type: "object" } }] }
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
      })
    `],
    timeout: 10_000,
  })
  expect((await add("ck_a", server("b"))).status.ck_a).toMatchObject({ status: "connected" })
  await expect(add("ck", server("a_b"))).rejects.toBeInstanceOf(McpRuntimeNameCollisionError)
  expect((await add("ck", server("safe", "a_b"))).status.ck).toMatchObject({ status: "connected" })
  const connection = (await state()).connections.ck!
  await expect(refreshConnectionCapabilityInventory(connection, 10_000, "tool")).rejects.toBeInstanceOf(McpRuntimeNameCollisionError)
  expect(connection.capabilitySnapshot.tool_definitions.map(tool => tool.name)).toEqual(["safe"])
})

projectTest("CK-10 preview includes a same-byte change in disk casing or executable mode", async root => {
  const { id: sessionID } = await Session.create({ kind: "assistant", title: "Rewind preview" })
  const target = await user(sessionID)
  const write = await user(sessionID)
  const filePath = path.join(root, "Run.sh")
  const bytes = Buffer.from("echo run\n")
  await fs.writeFile(process.platform === "win32" ? path.join(root, "run.sh") : filePath, bytes, { mode: 0o644 })
  await FileCheckpoints.record({
    sessionID, messageID: write.id, tool: "edit",
    files: [{ filePath, existedBefore: true, beforeBytes: bytes, afterBytes: bytes, beforeMode: 0o755, afterMode: 0o644 }],
  })
  expect((await SessionRewind.preview(sessionID, target.id)).affectedFiles).toEqual(["Run.sh"])
})

projectTest("CK-11/12 journal records publication and rolls back only owned paths", async (root, store) => {
  const targets = ["a", "b"].map(file => ({ file, before: { id: "tree", mode: "100644" } }))
  for (const { file } of targets) await fs.writeFile(path.join(root, file), "prior")
  const manifest = async () => {
    const [journal] = await fs.readdir(store)
    return JSON.parse(await fs.readFile(path.join(store, journal!, "manifest.json"), "utf8")) as unknown
  }
  let published: unknown
  const result = withRevertJournal({ root, git: store, targets }, async publish => {
    for (const { file } of targets) await publish(file, "100644", Buffer.from("snapshot"))
    published = await manifest()
    await fs.writeFile(path.join(root, "a"), "independent")
    throw new Error("interrupted snapshot")
  })
  await expect(result).rejects.toBeInstanceOf(SnapshotIntegrityError)
  expect(published).toMatchObject({
    version: 1, phase: "applying",
    targets: targets.map(({ file }) => ({
      file, preimage: { kind: "file", diskName: file, hash: expect.stringMatching(/^[a-f0-9]{64}$/) },
      published: { kind: "file", identity: expect.stringContaining(":"), diskName: file },
    })),
  })
  expect(await manifest()).toMatchObject({ phase: "rollback", outstanding: [{ file: "a" }] })
  expect(await Promise.all(targets.map(({ file }) => fs.readFile(path.join(root, file), "utf8")))).toEqual(["independent", "prior"])
})

projectTest("CK-14 organizer routes propagate caller cancellation and return persisted settlement", async () => {
  const app = GlobalMemoryRoutes()
  const reason = new Error("organizer cancelled")
  app.onError(error => Response.json({ message: error.message }, { status: 499 }))
  const stopped = await app.request("/user-memory/organize", { method: "POST", signal: AbortSignal.abort(reason) })
  expect([stopped.status, await stopped.json()]).toEqual([499, { message: reason.message }])
  const settled = await app.request("/user-memory/notes/absent-note", { method: "DELETE" })
  const { status, revision } = GlobalUserMemory.read()
  expect(await settled.json()).toMatchObject({ deleted: false, organize: { status, revision } })
})

projectTest("CK-15 uppercase JSONC is discovered and parsed as a service manifest", async root => {
  const manifest = path.join(root, "plugins", "Upper.JSONC")
  await fs.mkdir(path.dirname(manifest))
  await fs.writeFile(manifest, `// manifest comment
    {"packageSpecifier":"ck-plugin","serviceID":"ck-service","backendExport":"./backend","resources":[],}`)
  const url = pathToFileURL(manifest).href
  expect(await loadPlugin(root)).toContain(url)
  expect([pluginFileKind(url), pluginFileKind("Upper.JSON"), getPluginName(url), readPluginManifest(url).manifest.serviceID])
    .toEqual(["jsonc", "json", "service:ck-service", "ck-service"])
})

projectTest("CK-17 NUL-separated decomposed technical queries rank the literal match first", async () => {
  const projectId = Instance.project.id
  const scope = { projectId, source: "user", kind: "fact" } as const
  const match = Memory.writeFile({ ...scope, title: "Literal", content: "deploy café.ts", importance: 0, confidence: 0 })
  Memory.writeFile({ ...scope, title: "Loose", content: "deploy café ts", importance: 100, confidence: 100 })
  const winner = (query: string) => Memory.search({ projectId, query, minScore: 0, limit: 1 })[0]?.fileId
  expect([winner("deploy\0cafe\u0301.ts"), winner("deploy café.ts")]).toEqual([match.id, match.id])
})

projectTest("CK-18 settlement search reaches parts beyond 1,000 IDs with exact counts and cursors", async () => {
  const { id: sessionID } = await Session.create({ kind: "root", title: "Settlement history" })
  const taskID = Identifier.ascending("task")
  const parent = await user(sessionID)
  const now = Date.now()
  Database.immediateTransaction(db => {
    db.insert(EngineTaskTable).values({
      id: taskID, project_id: Instance.project.id, session_id: sessionID, source: "test",
      product_pillar: "work", title: "History", request: "Settlement search", time_created: now,
    }).run()
    for (let i = 0; i < 1005; i++) {
      const info = assistant(sessionID, parent.id)
      const id = info.id
      info.time.completed = now + i
      writeMessageContent(db, {
        info, parts: [{
          id: Identifier.ascending("part"), sessionID, messageID: id,
          type: "text", text: (i < 2 ? "early" : "later") + "-" + i,
        }],
      }, { publish: false, snapshot: true })
      db.insert(ProtocolEventTable).values({
        aggregate_type: "task", aggregate_id: taskID, project_id: Instance.project.id, kind: "event", type: "task.settled", seq: i + 1,
        emitted_at: now + i, source: "engine.task-control", payload: { assistantMessageID: id },
      }).run()
    }
  })
  expect(listMailbox({ limit: 1 }).items[0]?.body).toBe("later-1004")
  const first = listMailbox({ search: "early", limit: 1 })
  const last = listMailbox({ search: "early", cursor: first.nextCursor!, limit: 1 })
  expect([first.items[0]?.body, last.items[0]?.body, last.nextCursor, last.activeCount, last.unreadCount])
    .toEqual(["early-1", "early-0", null, 1005, 1005])
})
