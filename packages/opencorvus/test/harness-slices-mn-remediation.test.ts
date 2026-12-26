import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { RequestError } from "@agentclientprotocol/sdk"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { DirectoryIntegrityError } from "../src/project/project-contracts"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { Server } from "../src/server/server"
import { Question } from "../src/question"
import { AutomationService as Automation } from "../src/scheduler/automation-service"
import { recoverStartedTaskExecutions } from "../src/engine/host-recovery"
import { catalogStatusProjection, discoveredTools } from "../src/mcp/project-catalog"
import { hostSessionConnectionOwners } from "../src/mcp/instance-state"
import { mcpConfigDigest } from "../src/mcp/identity"
import { ACPSessionManager, mapAcpInvalidParamsError, mapAcpSessionLookupError } from "../src/acp/session"
import { Memory } from "../src/memory"
import { Database } from "../src/storage/db"
import { ToolPartOutcomeTable } from "../src/session/session.sql"
import { eq } from "drizzle-orm"
import { Identifier } from "../src/id/id"
import { hostGit } from "../src/util/git"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
})

async function git(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
  }
}

async function initGitProject(dir: string) {
  await fs.writeFile(path.join(dir, "README.md"), "# Slice MN Fixture\n")
  await git(dir, ["init", "-b", "main"])
  await git(dir, ["config", "user.email", "test@example.com"])
  await git(dir, ["config", "user.name", "Test"])
  await git(dir, ["add", "."])
  await git(dir, ["commit", "-m", "init"])
}

describe("Harness Slices M–N Backend Remediation Contracts", () => {
  test("M-01 and M-09: PATCH /session/:id enforces title validation and cancels pending questions on archive", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    const app = Server.App()
    const createRes = await app.request(
      `/session?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Archive Safety Chat", kind: "assistant" }),
      },
    )
    expect(createRes.status).toBe(200)
    const created = (await createRes.json()) as { id: string }

    // M-09: blank title and oversized (>200 chars) title must be rejected with HTTP 400
    const blankRes = await app.request(
      `/session/${created.id}?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "   " }),
      },
    )
    expect(blankRes.status).toBe(400)

    const longRes = await app.request(
      `/session/${created.id}?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "x".repeat(201) }),
      },
    )
    expect(longRes.status).toBe(400)

    // M-01: archiving via generic PATCH /session/:id settles pending questions immediately
    const askDone = Instance.provide({
      directory: dir.path,
      fn: () =>
        Question.ask({
          sessionID: created.id,
          questions: [
            {
              question: "Pick a color",
              header: "Color",
              options: [{ value: "red", label: "red", description: "Red option" }],
            },
          ],
        }).catch((err: unknown) => err),
    })

    // Wait briefly for Question.ask to register its pending entry
    for (let i = 0; i < 20; i++) {
      const pending = await Instance.provide({ directory: dir.path, fn: () => Question.list() })
      if (pending.some((q) => q.sessionID === created.id)) break
      await Bun.sleep(25)
    }

    const archiveRes = await app.request(
      `/session/${created.id}?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ time: { archived: Date.now() } }),
      },
    )
    expect(archiveRes.status).toBe(200)
    const archived = (await archiveRes.json()) as { time: { archived?: number } }
    expect(typeof archived.time.archived).toBe("number")

    const afterPending = await Instance.provide({ directory: dir.path, fn: () => Question.list() })
    expect(afterPending.filter((q) => q.sessionID === created.id)).toEqual([])
    const outcome = await askDone
    expect(outcome).toBeInstanceOf(Error)
  }, 30_000)

  test("M-02: /config and /session/:id/config redact sensitive channel credentials via canonical redactor", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    const secretMarker = "dummy-telegram-bot-token-slice-mn-secret"
    await fs.mkdir(path.join(dir.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(dir.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify(
        {
          channel: {
            telegram: {
              enabled: false,
              token: secretMarker,
            },
          },
        },
        null,
        2,
      ),
    )

    const app = Server.App()
    const cfgRes = await app.request(`/config?directory=${encodeURIComponent(dir.path)}`)
    const cfgText = await cfgRes.text()
    expect({ status: cfgRes.status, body: cfgRes.status === 200 ? "ok" : cfgText }).toEqual({ status: 200, body: "ok" })
    const cfgJson = JSON.parse(cfgText) as { channel?: { telegram?: { token?: string } } }
    expect(cfgJson.channel?.telegram?.token).toBe("<redacted>")

    const createRes = await app.request(
      `/session?directory=${encodeURIComponent(dir.path)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Redaction Session", kind: "assistant" }),
      },
    )
    expect(createRes.status).toBe(200)
    const session = (await createRes.json()) as { id: string }

    const sessionCfgRes = await app.request(
      `/session/${session.id}/config?directory=${encodeURIComponent(dir.path)}`,
    )
    expect(sessionCfgRes.status).toBe(200)
    const sessionCfgJson = (await sessionCfgRes.json()) as {
      config?: { channel?: { telegram?: { token?: string } } }
    }
    expect(sessionCfgJson.config?.channel?.telegram?.token).toBe("<redacted>")
  }, 30_000)

  test("M-03: cold-restart recovery settles interrupted standalone assistant question/running parts and tool outcomes", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    let sessionID = ""
    let assistantMessageID = ""
    let toolPartID = ""
    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const session = await Session.create({ title: "Cold Restart Question", kind: "assistant" })
        sessionID = session.id
        const userMsgID = Identifier.ascending("message")
        await Session.updateMessage({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() - 10_000 },
          agent: "chat",
          model: { providerID: "mock", modelID: "m-test" },
        })
        assistantMessageID = Identifier.ascending("message")
        await Session.updateMessage({
          id: assistantMessageID,
          sessionID: session.id,
          role: "assistant",
          author: "assistant",
          parentID: userMsgID,
          modelID: "m-test",
          providerID: "mock",
          protocol: "openai-chat",
          agent: "chat",
          path: { cwd: dir.path, root: dir.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() - 9_000 },
        })
        toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistantMessageID,
          type: "tool",
          callID: "call_cold_q_1",
          tool: "question",
          state: {
            status: "running",
            input: { questions: [{ question: "Continue?", header: "Q", options: [{ label: "Yes", description: "Yes" }] }] },
            time: { start: Date.now() - 9_000 },
          },
        })
      },
    })

    // Simulate cold host restart by disposing in-memory instances, then invoking startup recovery
    await Instance.disposeAll()
    const recovery = await recoverStartedTaskExecutions({ scopeProjectWorktree: dir.path })
    expect(recovery.failures).toEqual([])

    const recovered = await Instance.provide({
      directory: dir.path,
      fn: () => MessageStore.get({ sessionID, messageID: assistantMessageID }),
    })
    expect(recovered.info.role).toBe("assistant")
    expect(typeof (recovered.info as Message.Assistant).time.completed).toBe("number")
    const toolPart = recovered.parts.find((p): p is Message.ToolPart => p.type === "tool" && p.id === toolPartID)
    expect(toolPart?.state.status).toBe("error")

    const outcomeRow = Database.use((db) =>
      db.select().from(ToolPartOutcomeTable).where(eq(ToolPartOutcomeTable.request_part_id, toolPartID)).get(),
    )
    expect(outcomeRow).toBeDefined()
  }, 30_000)

  test("M-04 and M-05: automation fire history excludes superseded revisions and project target validates missing directory without model", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    const project = await Instance.provide({ directory: dir.path, fn: () => Instance.project })
    const future = new Date(Date.now() + 3_600_000)
    const dt = future.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")
    const rrule = `DTSTART:${dt}\nRRULE:FREQ=DAILY;COUNT=1`

    const created = await Automation.create({
      name: "Rev One",
      target: { scope: "project", projectIds: [project.id] },
      recurrence: rrule,
      prompt: "Check status",
    })
    const v2 = await Automation.update({
      id: created.id,
      expectedRevisionId: created.revisionId,
      name: "Rev Two",
    })
    const v3 = await Automation.update({
      id: created.id,
      expectedRevisionId: v2.revisionId,
      name: "Rev Three",
    })

    // M-04: Only the current revision's scheduled frontier should appear as scheduled (not superseded rev 1 & rev 2!)
    const fires = Automation.listFireHistory(created.id)
    expect(fires).toHaveLength(1)
    expect(fires[0]?.automationRevisionId).toBe(v3.revisionId)
    expect(fires[0]?.state).toBe("scheduled")

    await Automation.remove(created.id, v3.revisionId)

    // M-05: Missing project directory must throw ProjectDirectoryIntegrityError even when model is omitted
    const missingDir = await tmpdir()
    await initGitProject(missingDir.path)
    const missingProject = await Instance.provide({ directory: missingDir.path, fn: () => Instance.project })
    await Instance.disposeAll()
    await fs.rm(missingDir.path, { recursive: true, force: true })

    await expect(
      Automation.create({
        name: "Missing Dir Rule",
        target: { scope: "project", projectIds: [missingProject.id] },
        recurrence: rrule,
        prompt: "Should fail integrity check",
      }),
    ).rejects.toMatchObject({
      name: "ProjectDirectoryIntegrityError",
      data: { reason: "missing" },
    })
    // Clean up project record so afterEach remains tidy
    expect(Project.get(missingProject.id)).toBeDefined()
  }, 30_000)

  test("M-10: MCP project status and discoveredTools reflect live host-session connections when project state is disconnected", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    const mcpConfig = {
      notes: {
        type: "remote" as const,
        transport: "streamable-http" as const,
        url: "http://127.0.0.1:17885/mcp",
        enabled: true,
      },
    }
    await fs.mkdir(path.join(dir.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(dir.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ mcp: mcpConfig }, null, 2),
    )

    await Instance.provide({
      directory: dir.path,
      fn: async () => {
        const digest = mcpConfigDigest("notes", mcpConfig.notes)
        const owners = hostSessionConnectionOwners()
        owners.set("mcp:notes:ses_live", {
          serverName: "notes",
          generation: "1",
          owner: {
            id: "owner_live",
            close: async () => {},
            catalogSnapshot: () => ({
              owner_id: "owner_live",
              owner_revision: "rev_1",
              entries: [
                {
                  server_id: "notes",
                  connection_identity: "id_1",
                  config_digest: digest,
                  inventory_revision: "inv_1",
                  status: { status: "connected" },
                  inventory: {
                    inventory_revision: "inv_1",
                    tool_definitions: [
                      {
                        name: "echo_note",
                        description: "Echo a test note",
                        inputSchema: { type: "object", properties: {} },
                      },
                    ],
                    prompt_definitions: [],
                    resource_definitions: [],
                  },
                },
              ],
            }),
          },
        })

        const projected = catalogStatusProjection(undefined, mcpConfig)
        expect(projected.notes).toEqual({ status: "connected" })

        const tools = await discoveredTools()
        expect(tools.notes).toEqual([{ name: "echo_note", description: "Echo a test note" }])
        owners.clear()
      },
    })
  }, 30_000)

  test("K-10 and K-11: ACP maps directory integrity errors to -32602 and emits structured object error.data for missing sessions", () => {
    const missingDirErr = new DirectoryIntegrityError({
      directory: "/no/such/dir",
      reason: "missing",
      message: "Project directory does not exist",
    })
    const mapped = mapAcpInvalidParamsError(missingDirErr)
    expect(mapped).toBeInstanceOf(RequestError)
    expect(mapped?.code).toBe(-32602)
    expect(mapped?.data).toMatchObject({
      name: "ProjectDirectoryIntegrityError",
      reason: "missing",
    })

    // HTTP-serialized ProjectDirectoryIntegrityError payload via lookup mapper also maps to -32602
    let lookupErr: unknown
    try {
      mapAcpSessionLookupError("ses_1", "session.messages", {
        name: "ProjectDirectoryIntegrityError",
        data: { reason: "not-directory", message: "Path is not a directory" },
      })
    } catch (err) {
      lookupErr = err
    }
    expect(lookupErr).toBeInstanceOf(RequestError)
    expect((lookupErr as RequestError).code).toBe(-32602)
    expect((lookupErr as RequestError).data).toMatchObject({
      sessionId: "ses_1",
      operation: "session.messages",
      name: "ProjectDirectoryIntegrityError",
      reason: "not-directory",
    })

    // K-11: local ACPSessionManager.get() uses the exact same structured object shape as mapAcpSessionLookupError
    const manager = new ACPSessionManager({} as never)
    let localErr: unknown
    try {
      manager.get("ses_missing_123")
    } catch (err) {
      localErr = err
    }
    expect(localErr).toBeInstanceOf(RequestError)
    expect((localErr as RequestError).code).toBe(-32602)
    expect(typeof (localErr as RequestError).data).toBe("object")
    expect((localErr as RequestError).data).toMatchObject({
      sessionId: "ses_missing_123",
      operation: "session.get",
      error: {
        name: "NotFoundError",
        data: { message: "Session not found: ses_missing_123" },
      },
    })
  })

  test("M-12: Memory.search maps FTS5 excerpts against persisted chunks containing trailing newlines", async () => {
    await using dir = await tmpdir()
    await initGitProject(dir.path)

    await Instance.provide({
      directory: dir.path,
      fn: () => {
        const projectId = Instance.project.id
        Memory.writeFile({
          projectId,
          title: "Beta Orchid",
          key: "beta-orchid",
          kind: "fact",
          source: "agent",
          content: "Orchid watering schedule\n",
        })
        Memory.writeFile({
          projectId,
          title: "Beta Camellia",
          key: "beta-camellia",
          kind: "fact",
          source: "agent",
          content: "Camellia pruning log\r\n\r\n",
        })

        const fileHits = Memory.search({ projectId, query: "Orchid", resultUnit: "file" })
        expect(fileHits).toHaveLength(1)
        expect(fileHits[0]?.content).toBe("Orchid watering schedule")
        expect(fileHits[0]?.excerpt).toBe("Orchid watering schedule")

        const passageHits = Memory.search({ projectId, query: "Camellia", passageExcerpts: true })
        expect(passageHits).toHaveLength(1)
        expect(passageHits[0]?.content).toBe("Camellia pruning log")
        expect(passageHits[0]?.excerpt).toBe("Camellia pruning log")
      },
    })
  })
})
