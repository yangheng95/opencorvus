import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { MockLanguageModelV3 } from "ai/test"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database, and, eq, sql } from "@/storage/db"
import { Server } from "@/server/server"
import { withLLMActivity, LLMActivityError, DefaultLLMActivityPolicy } from "@/llm/activity"
import { streamText } from "@/llm/api"
import { ProviderLLM } from "@/provider/llm"
import { Provider } from "@/provider/provider"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { recordPeerChange, deleteSessionPeerChangesInTransaction } from "@/bus/peer-change"
import { ensureMissionSession } from "@/mission/session"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
} from "@/mission/execution-closure"
import {
  appendMissionExecutionClosureInTransaction,
  operatorAcceptedInputFingerprint,
} from "@/mission/execution-closure-transactions"
import { recoverMissionProcessSession } from "@/mission/process-recovery"
import { acquireControlLease, releaseControlLease } from "@/engine/control-lease"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { resolveOccurrenceHarnessGrants } from "@/session/conversation-turn-adapter"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import { canReplayCapability } from "@/capability/reveal-owner"
import { bindHarnessProjection } from "@/capability/harness-projection"
import { CapabilityRefCodec } from "@opencorvus-ai/util/capability-ref"
import { Config } from "@/config/config"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { ProjectIgnorePolicyError, readProjectIndex } from "@/file/project-index"
import { ArchivedSessionMutationError } from "@/session/archive-target"
import { ACP } from "@/acp/agent"
import { RequestError } from "@agentclientprotocol/sdk"

const cleanupDirs: string[] = []

async function makeTempDir(prefix: string, git = false): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  if (git) {
    execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "R37 Test"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "r37@example.invalid"], { cwd: dir, stdio: "ignore" })
    await fs.writeFile(path.join(dir, "README.md"), "r37 fixture\n", "utf8")
    execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" })
  }
  return dir
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 37 Wave 191 Backend Remediation (EM-03..EM-06, EM-12, EN-01, EN-03..EN-05)", () => {
  test("EM-03: replaying an explicit Mission abort Idempotency-Key does not close a freshly reopened Mission", async () => {
    const dir = await makeTempDir("opencorvus-r37-em03-", true)
    const app = Server.App()
    const { missionID, sessionID } = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const missionID = `draft-${randomUUID().replace(/-/g, "")}`
        const session = await ensureMissionSession({
          missionID,
          defaultCwd: dir,
          productPillar: "work",
          heldExpertSquadIDs: ["dynamic"],
          initialTitle: "EM-03 Mission",
        })
        const fp = operatorAcceptedInputFingerprint({
          text: "open 1",
          model: null,
          attachments: [],
          configPatch: {},
          context: {},
        })
        Database.immediateTransaction(() => {
          appendMissionExecutionClosureInTransaction({
            missionID,
            sessionID: session.id,
            operationID: randomUUID(),
            state: "opened",
            source: "mission.dispatch",
            requestID: "em03-open-1",
            requestFingerprint: fp,
          })
        })
        return { missionID, sessionID: session.id }
      },
    })

    const abort1 = await app.request(
      `http://localhost/mission/${missionID}/abort?directory=${encodeURIComponent(dir)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "em03-stale-abort",
          "X-Request-Id": "em03-stale-abort",
        },
        body: JSON.stringify({ surface: "api", reason: "EM-03 ordered close 1" }),
      },
    )
    expect(abort1.status).toBe(200)
    expect(await abort1.json()).toBe(true)

    const closed1 = currentMissionExecutionClosure(sessionID)
    expect(closed1?.state).toBe("closed")
    expect(closed1?.requestID).toBe("em03-stale-abort")

    // Reopen a brand-new Mission execution occurrence.
    const opened2EventID = await Instance.provide({
      directory: dir,
      fn: () => {
        const fp2 = operatorAcceptedInputFingerprint({
          text: "open 2",
          model: null,
          attachments: [],
          configPatch: {},
          context: {},
        })
        const opened2 = Database.immediateTransaction(() =>
          appendMissionExecutionClosureInTransaction({
            missionID,
            sessionID,
            operationID: randomUUID(),
            state: "opened",
            source: "mission.wake",
            requestID: "em03-open-2",
            requestFingerprint: fp2,
          }),
        )
        return opened2.eventID
      },
    })

    // Replay the stale abort key: must settle against prior closure without closing occurrence 2.
    const replay = await app.request(
      `http://localhost/mission/${missionID}/abort?directory=${encodeURIComponent(dir)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "em03-stale-abort",
          "X-Request-Id": "em03-stale-abort",
        },
        body: JSON.stringify({ surface: "api", reason: "EM-03 ordered close 1" }),
      },
    )
    expect(replay.status).toBe(200)
    expect(await replay.json()).toBe(true)

    const afterReplay = currentMissionExecutionClosure(sessionID)
    expect(afterReplay?.state).toBe("opened")
    expect(afterReplay?.eventID).toBe(opened2EventID)

    // A fresh explicit key cleanly closes occurrence 2.
    const abort2 = await app.request(
      `http://localhost/mission/${missionID}/abort?directory=${encodeURIComponent(dir)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "em03-fresh-abort-2",
        },
        body: JSON.stringify({ surface: "api", reason: "EM-03 ordered close 2" }),
      },
    )
    expect(abort2.status).toBe(200)
    const closed2 = currentMissionExecutionClosure(sessionID)
    expect(closed2?.state).toBe("closed")
    expect(closed2?.requestID).toBe("em03-fresh-abort-2")
  })

  test("EM-04: streamText persists explicit usageAttribution.projectID even without session attribution or after session deletion", async () => {
    const dir = await makeTempDir("opencorvus-r37-em04-", true)
    const projectID = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        return Instance.project.id
      },
    })

    const fakeModelInfo: Provider.Model = {
      id: "em04-model",
      providerID: "em04-provider",
      name: "EM04 Model",
      api: { id: "em04-model", url: "http://127.0.0.1:1", npm: "@ai-sdk/openai-compatible" },
      status: "active",
      headers: {},
      options: {},
      cost: { input: 1, output: 2, cache: { read: 0, write: 0 } },
      limit: { context: 32_000, output: 4_096 },
      capabilities: {
        temperature: true,
        reasoning: false,
        attachment: false,
        toolcall: false,
        input: { text: true, audio: false, image: false, video: false, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
    }

    const runOneStream = async (usageAttribution: { projectID: string; sessionID?: string; agentID?: string }) => {
      const mockLanguage = new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "text-start", id: "t1" })
              controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" })
              controller.enqueue({ type: "text-end", id: "t1" })
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              })
              controller.close()
            },
          }),
        }),
      })
      const ac = new AbortController()
      const res = streamText({
        model: ProviderLLM.wrapModel(mockLanguage, fakeModelInfo),
        messages: [{ role: "user", content: "hello" }],
        abortSignal: ac.signal,
        usagePurpose: "project_memory",
        usageAttribution,
      })
      await res.consumeStream()
    }

    await runOneStream({ projectID, agentID: "memory" })
    await runOneStream({ projectID, sessionID: "ses_deleted_mid_stream", agentID: "memory" })

    const rows = Database.use((db) =>
      db
        .select()
        .from(ProviderUsageEventTable)
        .where(
          and(
            eq(ProviderUsageEventTable.provider_id, "em04-provider"),
            eq(ProviderUsageEventTable.model_id, "em04-model"),
          ),
        )
        .all(),
    )
    expect(rows.length).toBe(2)
    expect(rows.every((row) => row.project_id === projectID)).toBe(true)
    expect(rows.some((row) => row.session_id === null)).toBe(true)
    expect(rows.some((row) => row.session_id === "ses_deleted_mid_stream")).toBe(true)
  })

  test("EM-05: recoverMissionProcessSession settles cleanly on closing/closed Mission instead of throwing recovery fault", async () => {
    const dir = await makeTempDir("opencorvus-r37-em05-", true)
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const missionID = `draft-${randomUUID().replace(/-/g, "")}`
        const session = await ensureMissionSession({
          missionID,
          defaultCwd: dir,
          productPillar: "work",
          heldExpertSquadIDs: ["dynamic"],
          initialTitle: "EM-05 Mission",
        })
        await closeMissionExecutionOperation({
          missionID,
          sessionID: session.id,
          source: "mission.abort",
          requestID: "em05-close",
          provenance: { kind: "request", surface: "api", reason: "ordered close" },
        })
        const recovered = await recoverMissionProcessSession(session.id)
        expect(recovered.status).toBe("closure_settled")

        // Also verify owned lifecycle lease reports owned rather than throwing.
        const lease = acquireControlLease({
          target: "lifecycle",
          targetID: `mission:${session.id}`,
          ownerOccurrenceID: "em05-holder",
          now: Date.now(),
          leaseMilliseconds: 60_000,
        })
        expect(lease.acquired).toBe(true)
        try {
          const deferred = await recoverMissionProcessSession(session.id)
          expect(deferred.status).toBe("owned")
        } finally {
          releaseControlLease({
            target: "lifecycle",
            targetID: `mission:${session.id}`,
            leaseID: lease.lease.id,
            ownerOccurrenceID: "em05-holder",
            now: Date.now(),
          })
        }
      },
    })
  })

  test("EM-06: LLMActivityError reports 1-based physical attempts started matching terminal telemetry", async () => {
    const policy = {
      ...DefaultLLMActivityPolicy,
      maxRetries: { ...DefaultLLMActivityPolicy.maxRetries, network: 2, default: 2 },
      backoffMs: () => 1,
    }
    let physicalCalls = 0
    let terminalAttempts = -1
    let thrown: unknown
    try {
      await withLLMActivity(
        { sessionID: "ses_em06", provider: "emlocal", model: "em-stream" },
        policy,
        new AbortController().signal,
        async () => {
          physicalCalls += 1
          throw new Error("ECONNRESET: socket hang up")
        },
        (event) => {
          if (event.type === "terminal") terminalAttempts = event.attempts
        },
      )
    } catch (error) {
      thrown = error
    }
    expect(physicalCalls).toBe(3)
    expect(terminalAttempts).toBe(3)
    expect(thrown).toBeInstanceOf(LLMActivityError)
    const err = thrown as LLMActivityError
    expect(err.attempts).toBe(3)
    expect(err.message).toContain("attempts=3")
  })

  test("EM-12: deleting a Session removes its session_peer_change rows while preserving sqlite_sequence monotonicity", async () => {
    const dir = await makeTempDir("opencorvus-r37-em12-", true)
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const s1 = await Session.create({ kind: "assistant", title: "EM-12 S1" })
        const s2 = await Session.create({ kind: "assistant", title: "EM-12 S2" })
        const project = { projectID: Instance.project.id, projectGeneration: Instance.projectGeneration }
        Database.immediateTransaction((db) => {
          recordPeerChange(db, project, { sessionID: s1.id, lane: "refresh" }, "writer-a")
          recordPeerChange(db, project, { sessionID: s1.id, lane: "assistant", messageID: "msg_1" }, "writer-a")
          recordPeerChange(db, project, { sessionID: s2.id, lane: "refresh" }, "writer-a")
        })
        const beforeSeq = Database.use(
          (db) =>
            db.get<{ seq: number }>(sql`SELECT seq FROM sqlite_sequence WHERE name='session_peer_change'`)?.seq ?? 0,
        )
        expect(beforeSeq).toBeGreaterThan(0)

        Database.immediateTransaction((db) => {
          deleteSessionPeerChangesInTransaction(db, { projectID: project.projectID, sessionIDs: [s1.id] })
        })

        const remainingS1 = Database.use((db) =>
          db.all<{ session_id: string }>(
            sql`SELECT session_id FROM session_peer_change WHERE project_id = ${project.projectID} AND session_id = ${s1.id}`,
          ),
        )
        const remainingS2 = Database.use((db) =>
          db.all<{ session_id: string }>(
            sql`SELECT session_id FROM session_peer_change WHERE project_id = ${project.projectID} AND session_id = ${s2.id}`,
          ),
        )
        const afterSeq = Database.use(
          (db) =>
            db.get<{ seq: number }>(sql`SELECT seq FROM sqlite_sequence WHERE name='session_peer_change'`)?.seq ?? 0,
        )
        expect(remainingS1).toEqual([])
        expect(remainingS2.length).toBe(1)
        expect(afterSeq).toBeGreaterThanOrEqual(beforeSeq)
      },
    })
  })

  test(
    "EN-01: ACP session-attached MCP server receives matching parent execution grant and reveals cleanly",
    async () => {
      const dir = await makeTempDir("opencorvus-r37-en01-", true)
      const mcpScript = path.join(dir, "en01-mcp.cjs")
      await fs.writeFile(
        mcpScript,
        `const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "enlab", version: "1.0.0" } } }) + "\\n");
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echoen", description: "Echo EN tool", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } }) + "\\n");
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "ECHO:" + (msg.params?.arguments?.text ?? "") }] } }) + "\\n");
  } else if (msg.id !== undefined) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
  }
});
`,
        "utf8",
      )

      await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "EN-01 ACP Session" })
          const detach = await HostSessionMcpRuntime.attachSessionServers(
            session.id,
            {
              enlab: {
                type: "local",
                command: [process.execPath, mcpScript],
              },
            },
            new AbortController().signal,
          )
          try {
            const config = await Config.get()
            const codingAgent = await PrimaryAssistantRegistry.get("coding", { config })
            expect(codingAgent).toBeDefined()
            const grants = await resolveOccurrenceHarnessGrants({
              agentID: "coding",
              session,
              agent: sessionRuntimeFromNativeAgent(codingAgent),
              config,
              includeMcpTools: true,
            })
            const attachedGrant = grants.grants.find(
              (g) => g.ref.kind === "mcp_server" && g.ref.local_ref === "enlab" && g.ref.owner_ref.startsWith("host-session-mcp:acp:"),
            )
            expect(attachedGrant).toBeDefined()
            expect(attachedGrant?.access).toBe("discover_execute")

            const built = await RuntimeCapabilityCatalog.snapshot({
              sessionID: session.id,
              agentID: "coding",
              config,
              permission: [],
              executionToolIDs: [],
              harnessGrants: grants,
            })
            const toolDescriptor = built.snapshot.descriptors.find(
              (d) => d.ref.kind === "mcp_tool" && d.ref.local_ref === "enlab_echoen",
            )
            expect(toolDescriptor).toBeDefined()
            const toolRef = toolDescriptor!.ref
            const parentBinding = built.mcpToolParentBindings.find(
              (b) => CapabilityRefCodec.encode(b.tool_ref) === CapabilityRefCodec.encode(toolRef),
            )
            expect(parentBinding).toBeDefined()
            expect(CapabilityRefCodec.encode(parentBinding!.server_ref)).toBe(
              CapabilityRefCodec.encode(attachedGrant!.ref),
            )
            const harness = bindHarnessProjection(grants, { catalogRevision: built.snapshot.catalog_revision })
            expect(
              canReplayCapability(
                built,
                harness,
                toolRef,
                toolRef,
                "enlab_echoen",
              ),
            ).toBe(true)

            // Verify explicit disable in conversation capability config revokes grant on work agent.
            const workAgent = await PrimaryAssistantRegistry.get("work", { config })
            expect(workAgent).toBeDefined()
            const disabledConfig = Config.Info.parse({
              ...config,
              primary_assistant_capabilities: {
                work: {
                  mcp_servers: { disabled: ["enlab"] },
                },
              },
            })
            const disabledGrants = await resolveOccurrenceHarnessGrants({
              agentID: "work",
              session,
              agent: sessionRuntimeFromNativeAgent(workAgent),
              config: disabledConfig,
              includeMcpTools: true,
            })
            expect(
              disabledGrants.grants.some((g) => g.ref.kind === "mcp_server" && g.ref.local_ref === "enlab"),
            ).toBe(false)
            const disabledBuilt = await RuntimeCapabilityCatalog.snapshot({
              sessionID: session.id,
              agentID: "work",
              config: disabledConfig,
              permission: [],
              executionToolIDs: [],
              harnessGrants: disabledGrants,
            })
            expect(
              disabledBuilt.snapshot.views.some(
                (v) => v.descriptor_ref.kind === "mcp_tool" && v.descriptor_ref.local_ref === "enlab_echoen",
              ),
            ).toBe(false)
          } finally {
            await detach()
          }
        },
      })
    },
    30_000,
  )

  test("EN-03: PATCH /session/:id/config rejects archived sessions with HTTP 409 ArchivedSessionMutationError and succeeds after restore", async () => {
    const dir = await makeTempDir("opencorvus-r37-en03-", true)
    const app = Server.App()
    const sessionID = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const s = await Session.create({ kind: "assistant", title: "EN-03 Session" })
        await Session.setArchived({ sessionID: s.id, time: Date.now() })
        return s.id
      },
    })

    const archivedPatch = await app.request(
      `http://localhost/session/${sessionID}/config?directory=${encodeURIComponent(dir)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variant: "high" }),
      },
    )
    expect(archivedPatch.status).toBe(409)
    const errBody = (await archivedPatch.json()) as { name: string; data: { sessionID: string; archivedAt: number } }
    expect(errBody.name).toBe(ArchivedSessionMutationError.name)
    expect(errBody.data.sessionID).toBe(sessionID)
    expect(typeof errBody.data.archivedAt).toBe("number")

    const restoreRes = await app.request(
      `http://localhost/session/${sessionID}?directory=${encodeURIComponent(dir)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ time: { archived: null } }),
      },
    )
    expect(restoreRes.status).toBe(200)

    const restoredPatch = await app.request(
      `http://localhost/session/${sessionID}/config?directory=${encodeURIComponent(dir)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ variant: null }),
      },
    )
    expect(restoredPatch.status).toBe(200)
  })

  test("EN-04: malformed .ignore maps native project-index exit 3 to HTTP 400 ProjectIgnorePolicyError", async () => {
    const dir = await makeTempDir("opencorvus-r37-en04-", true)
    await fs.mkdir(path.join(dir, "src"), { recursive: true })
    await fs.writeFile(path.join(dir, "src", "ok.ts"), "export const x = 1\n", "utf8")
    await fs.writeFile(path.join(dir, "src", ".ignore"), "[z-a]\n", "utf8")

    let directErr: unknown
    try {
      await readProjectIndex(dir)
    } catch (error) {
      directErr = error
    }
    expect(ProjectIgnorePolicyError.isInstance(directErr)).toBe(true)

    const app = Server.App()
    const badRes = await app.request(
      `http://localhost/find/file?query=ok&directory=${encodeURIComponent(dir)}`,
    )
    expect(badRes.status).toBe(400)
    const badBody = (await badRes.json()) as { name: string; data: { detail: string; message: string } }
    expect(badBody.name).toBe("ProjectIgnorePolicyError")
    expect(badBody.data.detail).toContain(".ignore")

    await fs.writeFile(path.join(dir, "src", ".ignore"), "ignored.tmp\n", "utf8")
    const goodRes = await app.request(
      `http://localhost/find/file?query=ok&directory=${encodeURIComponent(dir)}`,
    )
    expect(goodRes.status).toBe(200)
    const files = (await goodRes.json()) as string[]
    expect(files).toContain("src/ok.ts")
  })

  test("EN-05: ACP setSessionConfigOption projects ProviderModelNotFoundError details in -32602 error data", async () => {
    const dir = await makeTempDir("opencorvus-r37-en05-", true)
    await fs.writeFile(
      path.join(dir, "opencorvus.json"),
      JSON.stringify({
        provider: {
          enmock: {
            name: "EN Mock",
            npm: "@ai-sdk/openai-compatible",
            api: "http://127.0.0.1:19725/v1",
            models: {
              normal: { name: "normal" },
            },
          },
        },
      }),
      "utf8",
    )

    const sessionID = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        return (await Session.create({ kind: "assistant", title: "EN-05 Session" })).id
      },
    })

    const fakeSdk = {
      session: {
        get: async () => ({
          data: { id: sessionID, kind: "assistant", time: { created: Date.now(), updated: Date.now() } },
          error: undefined,
        }),
      },
      config: {
        providers: async () => ({
          data: {
            providers: [
              {
                id: "enmock",
                name: "EN Mock",
                models: {
                  normal: { id: "normal", name: "normal", variants: {} },
                },
              },
            ],
          },
        }),
      },
    }
    const acpConnAbort = new AbortController()
    const agent = new ACP.Agent(
      { signal: acpConnAbort.signal, sessionUpdate: async () => {} } as never,
      {
        sdk: fakeSdk as never,
        defaultModel: { providerID: "enmock", modelID: "normal" },
      },
    )
    ;(agent as unknown as { sessionManager: { prepareLoad: (...args: unknown[]) => Promise<unknown>; commit: (s: unknown) => unknown } }).sessionManager.commit(
      await (agent as unknown as { sessionManager: { prepareLoad: (...args: unknown[]) => Promise<unknown> } }).sessionManager.prepareLoad(
        sessionID,
        dir,
        [],
        { providerID: "enmock", modelID: "normal" },
        "coding",
      ),
    )

    let caught: unknown
    try {
      await agent.setSessionConfigOption({
        sessionId: sessionID,
        configId: "model",
        value: "enmock/missing",
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RequestError)
    const rpcErr = caught as RequestError
    expect(rpcErr.code).toBe(-32602)
    const data = rpcErr.data as Record<string, unknown>
    expect(data.name).toBe("ProviderModelNotFoundError")
    expect(data.providerID).toBe("enmock")
    expect(data.modelID).toBe("missing")
  })
})
