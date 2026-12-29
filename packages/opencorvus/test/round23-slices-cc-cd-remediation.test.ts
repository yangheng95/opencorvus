import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import {
  AgentSideConnection,
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type Client,
} from "@agentclientprotocol/sdk"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { ACP } from "@/acp/agent"
import { ConfigPaths } from "@/config/paths"
import { FormatError } from "@/cli/error"
import { importSessionFromFile, ImportDeletedSessionFencedError } from "@/cli/cmd/import"
import { EngineService } from "@/task-api"
import { persistEstablishedTask } from "./fixture/engine-task"
import { prepareDirectoryTaskBinding } from "./fixture/engine-git"
import { Identifier } from "@/id/id"
import { missionRecord } from "@/mission/projection"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { executionLifecycleOrderKey } from "@/session/status"
import { SessionDeletionFenceError } from "@/session/deletion-authority"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Provider.resetAll()
  await resetMemoryDatabase()
})

function createAcpPair(sdk: ReturnType<typeof createOpenCorvusClient>) {
  let agentInput!: ReadableStreamDefaultController<Uint8Array>
  let clientInput!: ReadableStreamDefaultController<Uint8Array>
  const agentReadable = new ReadableStream<Uint8Array>({ start: (c) => { agentInput = c } })
  const clientReadable = new ReadableStream<Uint8Array>({ start: (c) => { clientInput = c } })
  const agent = new AgentSideConnection(
    (connection) => new ACP.Agent(connection, { sdk }),
    ndJsonStream(new WritableStream<Uint8Array>({ write: (chunk) => clientInput.enqueue(chunk) }), agentReadable),
  )
  const client = new ClientSideConnection(
    () =>
      ({
        async sessionUpdate() {},
        async requestPermission() {
          return { outcome: { outcome: "cancelled" } }
        },
      }) as Client,
    ndJsonStream(new WritableStream<Uint8Array>({ write: (chunk) => agentInput.enqueue(chunk) }), clientReadable),
  )
  return {
    client,
    async close() {
      agentInput.close()
      clientInput.close()
      await Promise.all([agent.closed, client.closed])
    },
  }
}

describe("Round 23 backend remediation contracts (CC-01, CC-02, CD-01)", () => {
  test("CC-01: ACP setSessionConfigOption persists model and variant to session config authority across fork and fresh reconnect", async () => {
    await using project = await memoryProject("r23-cc01-acp-continuity")
    const observedRequests: Array<{ model: string; stream: boolean; reasoning_effort?: string; hasTools: boolean }> = []
    const providerServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          model: string
          stream: boolean
          reasoning_effort?: string
          tools?: unknown[]
        }
        expect(body.stream).toBe(true)
        observedRequests.push({
          model: body.model,
          stream: body.stream,
          reasoning_effort: body.reasoning_effort,
          hasTools: Array.isArray(body.tools) && body.tools.length > 0,
        })
        const encode = (data: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`)
        const chunk = {
          id: "cc01-stream",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: { content: "Continuity confirmed." }, finish_reason: null }],
        }
        const end = {
          ...chunk,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }
        return new Response(new Blob([encode(chunk), encode(end), "data: [DONE]\n\n"]), {
          headers: { "Content-Type": "text/event-stream" },
        })
      },
    })

    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      ConfigPaths.projectFile(project.path),
      JSON.stringify({
        provider: {
          cc: {
            name: "CC Mock",
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: `http://127.0.0.1:${providerServer.port}/v1`, apiKey: "synthetic-key" },
            models: {
              alpha: {
                name: "Alpha",
                reasoning: true,
                tool_call: true,
                limit: { context: 64000, output: 4096 },
              },
              beta: {
                name: "Beta",
                reasoning: true,
                tool_call: true,
                limit: { context: 64000, output: 4096 },
                variants: {
                  deep: { reasoningEffort: "high" },
                },
              },
            },
          },
        },
        model: "cc/alpha",
      }),
      "utf8",
    )

    const httpServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
    const sdk = createOpenCorvusClient({
      baseUrl: `http://127.0.0.1:${httpServer.port}`,
      directory: project.path,
    })

    const first = createAcpPair(sdk)
    let sourceSessionID = ""
    let prePromptSessionID = ""
    let forkedSessionID = ""
    try {
      await first.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })

      // 1. Select cc/beta/deep BEFORE first prompt, then verify fresh reconnect preserves it
      const prePrompt = await first.client.newSession({ cwd: project.path, mcpServers: [] })
      prePromptSessionID = prePrompt.sessionId
      const prePromptSelected = await first.client.setSessionConfigOption({
        sessionId: prePromptSessionID,
        configId: "model",
        value: "cc/beta/deep",
      })
      expect(prePromptSelected.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta/deep" })

      // 2. Select cc/beta/deep, prompt, and fork
      const created = await first.client.newSession({ cwd: project.path, mcpServers: [] })
      sourceSessionID = created.sessionId
      await first.client.setSessionConfigOption({
        sessionId: sourceSessionID,
        configId: "model",
        value: "cc/beta/deep",
      })
      expect(
        await first.client.prompt({
          sessionId: sourceSessionID,
          prompt: [{ type: "text", text: "First turn with explicit beta/deep." }],
        }),
      ).toMatchObject({ stopReason: "end_turn" })

      const forked = await first.client.unstable_forkSession({
        cwd: project.path,
        sessionId: sourceSessionID,
        mcpServers: [],
      })
      forkedSessionID = forked.sessionId
      expect(forked.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta/deep" })
      expect(
        await first.client.prompt({
          sessionId: forkedSessionID,
          prompt: [{ type: "text", text: "Forked turn must keep beta/deep." }],
        }),
      ).toMatchObject({ stopReason: "end_turn" })
    } finally {
      await first.close()
    }

    // 3. Fresh ACP connection loads both the prompted session and the pre-prompt session
    const second = createAcpPair(sdk)
    try {
      await second.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      const reloaded = await second.client.loadSession({
        cwd: project.path,
        sessionId: sourceSessionID,
        mcpServers: [],
      })
      expect(reloaded.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta/deep" })
      expect(
        await second.client.prompt({
          sessionId: sourceSessionID,
          prompt: [{ type: "text", text: "Reloaded turn must keep beta/deep." }],
        }),
      ).toMatchObject({ stopReason: "end_turn" })

      const reloadedPrePrompt = await second.client.loadSession({
        cwd: project.path,
        sessionId: prePromptSessionID,
        mcpServers: [],
      })
      expect(reloadedPrePrompt.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta/deep" })
      expect(
        await second.client.prompt({
          sessionId: prePromptSessionID,
          prompt: [{ type: "text", text: "Pre-prompt selection survives fresh load." }],
        }),
      ).toMatchObject({ stopReason: "end_turn" })

      // 4. Explicit return to default effort (cc/beta without variant) persists across fork and fresh reconnect
      const loadedFork = await second.client.loadSession({
        cwd: project.path,
        sessionId: forkedSessionID,
        mcpServers: [],
      })
      expect(loadedFork.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta/deep" })
      const cleared = await second.client.setSessionConfigOption({
        sessionId: forkedSessionID,
        configId: "model",
        value: "cc/beta",
      })
      expect(cleared.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta" })
      expect(cleared._meta).toMatchObject({ opencorvus: { modelId: "cc/beta", variant: null } })
    } finally {
      await second.close()
    }

    const third = createAcpPair(sdk)
    try {
      await third.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      const reloadedCleared = await third.client.loadSession({
        cwd: project.path,
        sessionId: forkedSessionID,
        mcpServers: [],
      })
      expect(reloadedCleared.configOptions?.[0]).toMatchObject({ id: "model", currentValue: "cc/beta" })
      expect(
        await third.client.prompt({
          sessionId: forkedSessionID,
          prompt: [{ type: "text", text: "Default effort persists after reconnect." }],
        }),
      ).toMatchObject({ stopReason: "end_turn" })
    } finally {
      await third.close()
      await httpServer.stop(true)
      await providerServer.stop(true)
    }

    const toolTurns = observedRequests.filter((req) => req.hasTools)
    expect(toolTurns).toEqual([
      { model: "beta", stream: true, reasoning_effort: "high", hasTools: true },
      { model: "beta", stream: true, reasoning_effort: "high", hasTools: true },
      { model: "beta", stream: true, reasoning_effort: "high", hasTools: true },
      { model: "beta", stream: true, reasoning_effort: "high", hasTools: true },
      { model: "beta", stream: true, reasoning_effort: undefined, hasTools: true },
    ])
  }, 90_000)

  test("CC-02: importing a snapshot for a permanently deleted session explains tombstone fence and rollout transfer path", async () => {
    await using project = await memoryDirectory()
    let snapshotFile = ""
    let deletedSessionID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "Deleted Snapshot Target" })
        deletedSessionID = session.id
        const snapshot = {
          schemaVersion: 1,
          info: session,
          messages: [],
        }
        snapshotFile = path.join(project.path, "deleted-snapshot.json")
        await fs.writeFile(snapshotFile, JSON.stringify(snapshot, null, 2), "utf8")
        const archived = await Session.setArchived({ sessionID: session.id, time: Date.now() })
        const delRes = await Server.App().request(
          `http://127.0.0.1/session/${encodeURIComponent(session.id)}?directory=${encodeURIComponent(project.path)}&expectedArchivedAt=${archived.time.archived}`,
          { method: "DELETE" },
        )
        expect(delRes.status).toBe(200)
      },
    })

    let caught: unknown
    try {
      await importSessionFromFile(snapshotFile, project.path)
    } catch (error) {
      caught = error
    }
    expect(ImportDeletedSessionFencedError.isInstance(caught)).toBe(true)
    expect((caught as Error).cause).toBeInstanceOf(SessionDeletionFenceError)
    const formatted = FormatError(caught)
    expect(formatted).toContain(deletedSessionID)
    expect(formatted).toContain("opencorvus session rollout")
    expect(formatted).toContain("opencorvus session import-rollout")
  }, 30_000)

  test("CD-01: missionRecord derives child Task latestTurnFailed and latestTurnStopped from canonical orchestrator execution projection", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await ensureMissionSession({
          missionID: "r23-cd01-mission",
          defaultCwd: project.path,
          productPillar: "code",
          heldExpertSquadIDs: ["base"],
        })
        let now = Date.now()
        const taskID = Identifier.ascending("task")
        const rootSession = Session.prepareRootNext({ kind: "root", directory: project.path, title: "Dispatch exceptions" })
        const projectID = Instance.project.id
        const packageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "base",
          version: "2026.08.06.1",
          packageDigest: "c".repeat(64),
        }
        persistEstablishedTask({
          taskID,
          rootSession,
          now,
          projectID,
          title: "Dispatch exceptions",
          request: "Validate dispatch exceptions",
          productPillar: "code",
          source: "mission",
          metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } },
          packageRevision,
          executionCapsuleBinding: await prepareDirectoryTaskBinding({
            taskID,
            projectID,
            rootDirectory: project.path,
            mode: "native",
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        await EngineService.cancelTask(taskID, {
          origin: {
            actor: "user",
            source: "task.cancel",
            requestID: `${taskID}:idle`,
            surface: "api",
            reason: "Settle creation ingress",
          },
        })

        // Real Task turns execute in the orchestrator child session (NOT rootSession.id which stays empty)
        const orchestratorSession = await Session.createNext({
          directory: project.path,
          parentID: rootSession.id,
          kind: "orchestrator",
          title: "Agent: Dispatch exceptions",
        })
        const workerSession = await Session.createNext({
          directory: project.path,
          parentID: orchestratorSession.id,
          kind: "assistant",
          title: "Child helper: sub-step",
        })

        const model = { providerID: "lab", modelID: "atlas" }
        async function recordOccurrence(
          sessionID: string,
          agent: string,
          reason: "completed" | "error" | "aborted",
          errorText?: string,
        ) {
          const inputID = Identifier.ascending("message")
          await Session.updateMessage({
            sessionID,
            role: "user",
            id: inputID,
            author: "orchestrator",
            agent,
            time: { created: ++now },
            model,
          })
          await ProtocolStore.appendEvent({
            kind: "event",
            type: "agent.execution.lifecycle",
            aggregate: "task",
            aggregate_id: taskID,
            task_id: null,
            session_id: sessionID,
            source: "r23-cd01-test",
            emitted_at: ++now,
            order_key: executionLifecycleOrderKey(sessionID, inputID),
            payload: {
              inputMessageID: inputID,
              status: {
                type: "terminal",
                reason,
                ...(errorText ? { error: errorText } : {}),
              },
            },
          })
        }

        // 1. Orchestrator turn fails while rootSession has 0 messages -> Mission enters attention with latestTurnFailed=true
        await recordOccurrence(orchestratorSession.id, "orchestrator", "error", "APIError: HTTP 400")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          latestTurnFailed: false,
          tasks: [{ id: taskID, latestTurnFailed: true, latestTurnStopped: false, activityStatus: "inactive" }],
        })

        // 2. Orchestrator turn is explicitly aborted -> attention with latestTurnStopped=true, latestTurnFailed=false
        await recordOccurrence(orchestratorSession.id, "orchestrator", "aborted", "Operator stopped task")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "attention",
          tasks: [{ id: taskID, latestTurnFailed: false, latestTurnStopped: true, activityStatus: "inactive" }],
        })

        // 3. Delegated child session aborts, but top-level orchestrator retry completes -> Mission returns to review!
        await recordOccurrence(workerSession.id, "coding", "aborted", "Child cancelled")
        await recordOccurrence(orchestratorSession.id, "orchestrator", "completed")
        expect(missionRecord(mission)).toMatchObject({
          boardLane: "review",
          tasks: [{ id: taskID, latestTurnFailed: false, latestTurnStopped: false, activityStatus: "inactive" }],
        })
      },
    })
  }, 60_000)
})
