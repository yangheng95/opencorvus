import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Database, and, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ensureMissionSession } from "@/mission/session"
import { EngineTaskTable } from "@/engine/engine.sql"
import { currentMissionTasks, taskExecutionEligible } from "@/engine/task-scope"
import { insertEngineTask, requireExecutableTask, TaskExecutionIneligibleError } from "@/engine/task"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Session } from "@/session"
import { SessionInboxItemTable, SessionTable } from "@/session/session.sql"
import { Message } from "@/session/message"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { PluginHookError } from "@/plugin/host/hook-lifetime"
import { loadIssue } from "@/provider/provider-declarations"
import { PluginInitializationUnavailableError } from "@/config/candidate-error"
import { namedErrorStatus } from "@/server/error-handler"
import { recoverStartedTaskProjects } from "@/engine/host-recovery"
import { AzureAuthPlugin } from "@/plugin/azure"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import { Config } from "@/config/config"
import { topRowCandidates } from "@/work-ledger/candidate-query"
import { tmpdir } from "./fixture/fixture"

describe("Round 20 Slices EG-EH & EJ-07 backend remediation contracts", () => {
  test("EG-01: requireExecutableTask enforces parent Mission archive and closure while preserving currentMissionTasks visibility and reopen", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const now = Date.now()
        const projectID = Instance.project.id
        const missionID = `wake-eg01-${Identifier.ascending("session").slice(-8).toLowerCase()}`
        const missionSession = await ensureMissionSession({
          missionID,
          defaultCwd: tmp.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
          initialTitle: "EG-01 Parent Mission",
        })
        const taskSession = await Session.create({
          title: "EG-01 Child Task Session",
          parentID: missionSession.id,
          kind: "orchestrator",
        })
        const taskID = Identifier.ascending("task")
        Database.transaction((db) => {
          insertEngineTask(db, {
            taskID,
            projectID,
            sessionID: taskSession.id,
            source: "mission",
            productPillar: "code",
            title: "EG-01 Mission Child Task",
            request: "Deliver verified output",
            priority: 0,
            metadata: {
              actor: "mission",
              mission: { id: missionID, session_id: missionSession.id },
            },
            timeCreated: now,
          })
        })

        // 1. Open, unarchived Mission -> executable & listed
        const openRow = Database.transaction((db) => requireExecutableTask(db, taskID))
        expect(openRow.id).toBe(taskID)

        // 2. Archive Mission Session + emit mission.execution.closed -> rejected by requireExecutableTask, still listed by currentMissionTasks
        const openCorr = crypto.randomUUID()
        const closeCorr = crypto.randomUUID()
        Database.transaction((db) => {
          db.update(SessionTable)
            .set({ time_archived: now + 100, time_updated: now + 100 })
            .where(eq(SessionTable.id, missionSession.id))
            .run()
          db.insert(ProtocolEventTable)
            .values({
              id: Identifier.ascending("protocol_event"),
              kind: "event",
              project_id: projectID,
              aggregate_type: "session",
              aggregate_id: missionSession.id,
              seq: 100,
              type: "mission.execution.closed",
              source: "mission.archive",
              correlation_id: closeCorr,
              emitted_at: now + 110,
              payload: {
                missionID,
                requestID: "req-eg01-close",
                provenance: { kind: "operator" },
              },
            })
            .run()
        })

        expect(() => Database.transaction((db) => requireExecutableTask(db, taskID))).toThrow(
          TaskExecutionIneligibleError,
        )
        const boardRowsWhileArchived = Database.use((db) =>
          db
            .select({ id: EngineTaskTable.id })
            .from(EngineTaskTable)
            .where(currentMissionTasks({ projectID, missionID, sessionID: missionSession.id }))
            .all(),
        )
        expect(boardRowsWhileArchived.map((r) => r.id)).toEqual([taskID])

        // 3. Restoring Mission Session alone while still closed stays ineligible
        Database.transaction((db) => {
          db.update(SessionTable)
            .set({ time_archived: null, time_updated: now + 200 })
            .where(eq(SessionTable.id, missionSession.id))
            .run()
        })
        expect(() => Database.transaction((db) => requireExecutableTask(db, taskID))).toThrow(
          TaskExecutionIneligibleError,
        )

        // 4. Emitting mission.execution.opened makes child Task executable again
        Database.transaction((db) => {
          db.insert(ProtocolEventTable)
            .values({
              id: Identifier.ascending("protocol_event"),
              kind: "event",
              project_id: projectID,
              aggregate_type: "session",
              aggregate_id: missionSession.id,
              seq: 101,
              type: "mission.execution.opened",
              source: "mission.wake",
              correlation_id: openCorr,
              emitted_at: now + 210,
              payload: {
                missionID,
                requestID: "req-eg01-reopen",
                requestFingerprint: "a".repeat(64),
              },
            })
            .run()
        })
        const reopenedRow = Database.transaction((db) => requireExecutableTask(db, taskID))
        expect(reopenedRow.id).toBe(taskID)
        const eligibleCount = Database.use((db) =>
          db
            .select({ id: EngineTaskTable.id })
            .from(EngineTaskTable)
            .where(and(eq(EngineTaskTable.id, taskID), taskExecutionEligible))
            .all(),
        )
        expect(eligibleCount).toHaveLength(1)
      },
    })
  })

  test("EG-02: startup settled background subagent reconciliation wakes live parent idempotently exactly once", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const now = Date.now()
        const parent = await Session.create({ title: "EG-02 Parent", kind: "assistant" })
        const originUserID = Identifier.ascending("message")
        await Session.updateMessage({
          id: originUserID,
          sessionID: parent.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "coding",
          model: { providerID: "eg02", modelID: "mock" },
        })
        const child = await Session.create({
          title: "EG-02 Background Child",
          parentID: parent.id,
          kind: "delegated-worker",
          metadata: {
            delegation: {
              kind: "session-local",
              background: true,
              agent: "coding",
              parentMessageID: originUserID,
              parentDirectory: tmp.path,
              toolCallID: "call_eg02_bg",
            },
          },
        })
        const childUserID = Identifier.ascending("message")
        await Session.updateMessage({
          id: childUserID,
          sessionID: child.id,
          role: "user",
          author: "user",
          time: { created: now + 5 },
          agent: "coding",
          model: { providerID: "eg02", modelID: "mock" },
        })
        const childFinalID = Identifier.ascending("message")
        await Session.updateMessage({
          id: childFinalID,
          sessionID: child.id,
          role: "assistant",
          author: "coding",
          parentID: childUserID,
          time: { created: now + 10, completed: now + 20 },
          modelID: "mock",
          providerID: "eg02",
          mode: "coding",
          agent: "coding",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "error",
          error: new Message.ProcessExecutionInterruptedError({
            message: "Process execution interrupted during cold restart",
          }).toObject(),
        })

        const discovered = BackgroundWakeup.listUnreconciledSettledBackgroundSubagents(Instance.project.id)
        expect(discovered.some((entry) => entry.childSessionID === child.id)).toBe(true)

        await BackgroundWakeup.reconcileProjectSettledBackgroundSubagents(Instance.project.id)
        // Second call must remain strictly idempotent (zero duplicate rows).
        await BackgroundWakeup.reconcileProjectSettledBackgroundSubagents(Instance.project.id)

        const inboxItems = Database.use((db) =>
          db
            .select()
            .from(SessionInboxItemTable)
            .where(eq(SessionInboxItemTable.session_id, parent.id))
            .all(),
        )
        const expectedRequestID = `subagent-settled:${child.id}:${childFinalID}`
        const matching = inboxItems.filter((item) => item.request_id === expectedRequestID)
        expect(matching).toHaveLength(1)
        expect(matching[0]!.source_kind).toBe("subagent")
        expect(
          BackgroundWakeup.listUnreconciledSettledBackgroundSubagents(Instance.project.id).map((e) => e.childSessionID),
        ).toEqual([])
      },
    })
  })

  test("EG-04: transient plugin hook timeout maps to 503 PluginInitializationUnavailableError and retries startup recovery", async () => {
    const timeoutErr = new PluginHookError("PLUGIN_HOOK_TIMEOUT", "initialization (internal:AzureAuthPlugin)")
    const issue = loadIssue("plugin.catalog", timeoutErr)
    expect(issue.code).toBe("PLUGIN_HOOK_TIMEOUT")
    expect(issue.phase).toBe("plugin.catalog")

    const unavailable = new PluginInitializationUnavailableError({
      message: `config.plugin: ${issue.message}`,
      code: "PLUGIN_HOOK_TIMEOUT",
    })
    expect(namedErrorStatus(unavailable)).toBe(503)

    let attempts = 0
    const recovery = await recoverStartedTaskProjects({
      directories: ["d:\\eg04-transient-project"],
      initializeProject: async () => {
        attempts += 1
        if (attempts === 1) throw unavailable
      },
    })
    expect(attempts).toBe(2)
    expect(recovery.initialized).toBe(1)
    expect(recovery.failures).toEqual([])

    const hooks = await AzureAuthPlugin({} as Parameters<typeof AzureAuthPlugin>[0], { azAvailable: false })
    expect(hooks.auth?.methods.map((m) => m.id)).toEqual(["api-key"])
  })

  test("EH-01: session-scoped ACP MCP attachment churn stays isolated from project mcp-config owner revision", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const config = await Config.get()
        const sessionA = await Session.create({ title: "EH-01 Session A", kind: "assistant" })
        const sessionB = await Session.create({ title: "EH-01 Session B", kind: "assistant" })

        const snapshotFor = async (sessionID: string) =>
          RuntimeCapabilityCatalog.snapshot({
            sessionID,
            agentID: "coding",
            config,
            executionToolIDs: ["read"],
            permission: [],
          })

        const mcpScript = path.join(tmp.path, "eh01-mcp.cjs")
        await fs.writeFile(
          mcpScript,
          [
            `const rl = require("node:readline").createInterface({ input: process.stdin });`,
            `const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");`,
            `rl.on("line", (line) => {`,
            `  if (!line.trim()) return;`,
            `  const msg = JSON.parse(line);`,
            `  if (msg.id === undefined) return;`,
            `  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {}, prompts: {}, resources: {} }, serverInfo: { name: "eh01", version: "1.0.0" } } });`,
            `  if (msg.method === "tools/list") return send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } });`,
            `  if (msg.method === "prompts/list") return send({ jsonrpc: "2.0", id: msg.id, result: { prompts: [] } });`,
            `  if (msg.method === "resources/list") return send({ jsonrpc: "2.0", id: msg.id, result: { resources: [] } });`,
            `  return send({ jsonrpc: "2.0", id: msg.id, result: {} });`,
            `});`,
          ].join("\n"),
          "utf8",
        )
        const editorSpec = {
          editor_ephemeral: {
            type: "local" as const,
            command: ["node", mcpScript],
          },
        }
        const ac = new AbortController()
        try {
          // Attach a real stdio session-scoped editor MCP server on Session A
          await HostSessionMcpRuntime.attachSessionServers(sessionA.id, editorSpec, ac.signal)
          const snapAWithAttach = await snapshotFor(sessionA.id)
          const attachedServerDescriptors = snapAWithAttach.snapshot.descriptors.filter(
            (d) => d.ref.kind === "mcp_server" && d.ref.local_ref === "editor_ephemeral",
          )
          expect(attachedServerDescriptors).toHaveLength(1)
          expect(attachedServerDescriptors[0]!.ref.owner_ref.startsWith("host-session-mcp:")).toBe(true)

          // Detach on Session A and snapshot both Session A and independent Session B
          await HostSessionMcpRuntime.attachSessionServers(sessionA.id, {}, ac.signal)
          const snapAAfterDetach = await snapshotFor(sessionA.id)
          const snapB = await snapshotFor(sessionB.id)
          expect(snapAAfterDetach.snapshot.owner_revisions["mcp-config"]).toBe(
            snapAWithAttach.snapshot.owner_revisions["mcp-config"],
          )
          expect(snapB.snapshot.owner_revisions["mcp-config"]).toBe(
            snapAWithAttach.snapshot.owner_revisions["mcp-config"],
          )

          // Re-attach on Session B and detach again inside the same warm project Instance
          await HostSessionMcpRuntime.attachSessionServers(sessionB.id, editorSpec, ac.signal)
          const snapBWithAttach = await snapshotFor(sessionB.id)
          await HostSessionMcpRuntime.attachSessionServers(sessionB.id, {}, ac.signal)
          const snapBAfterDetach = await snapshotFor(sessionB.id)
          expect(snapBWithAttach.snapshot.owner_revisions["mcp-config"]).toBe(
            snapBAfterDetach.snapshot.owner_revisions["mcp-config"],
          )
        } finally {
          await HostSessionMcpRuntime.dispose(sessionA.id)
          await HostSessionMcpRuntime.dispose(sessionB.id)
        }
      },
    })
  })

  test("EJ-07: work-ledger search resolves ordinal-prefixed duplicate chat queries while preserving literal numbered titles", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        Instance.ensureRegistered()
        const baseTime = Date.now() - 10_000
        const twins: Session.Info[] = []
        for (let i = 0; i < 4; i += 1) {
          const s = await Session.create({
            title: "Twin Orchard",
            kind: "assistant",
            metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
          })
          Database.transaction((db) => {
            db.update(SessionTable)
              .set({ time_created: baseTime + i * 100, time_updated: baseTime + i * 100 })
              .where(eq(SessionTable.id, s.id))
              .run()
          })
          twins.push(s)
        }
        const literalNumbered = await Session.create({
          title: "3. Release Checklist",
          kind: "assistant",
          metadata: { conversation: { surface: "right-sidebar", experience: "chat" } },
        })

        const ordinalHits = topRowCandidates({
          limit: 20,
          directory: tmp.path,
          search: "3. Twin Orchard",
        })
        expect(ordinalHits.filter((row) => row.kind === "chat").map((row) => row.id)).toEqual([twins[2]!.id])

        const literalHits = topRowCandidates({
          limit: 20,
          directory: tmp.path,
          search: "3. Release Checklist",
        })
        expect(literalHits.filter((row) => row.kind === "chat").map((row) => row.id)).toEqual([literalNumbered.id])
      },
    })
  })
})
