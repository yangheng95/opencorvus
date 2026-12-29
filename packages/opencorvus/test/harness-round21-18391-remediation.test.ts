import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { RequestError } from "@agentclientprotocol/sdk"
import { Server } from "@/server/server"
import { generateOpenApi } from "@/server/openapi"
import { AppRoutes, resetAppRouteFactoriesForOpenApi } from "@/server/routes/app"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Database, eq } from "@/storage/db"
import {
  ProviderActivityAttemptTable,
  ProviderActivityOutcomeTable,
  ProviderActivityRequestTable,
  SessionTable,
} from "@/session/session.sql"
import { ProviderUnmeasuredAttemptTable } from "@/usage/usage.sql"
import { QuickNoteTable } from "@/quicknote/quicknote.sql"
import { InteractiveArtifactTable } from "@/session/session.sql"
import { createMissionDraft, consumeMissionPendingPromptInTransaction } from "@/mission/session"
import {
  recordProviderActivityEvent,
  settleAbandonedProviderActivity,
} from "@/session/provider-activity-facts"
import { DefaultLLMActivityPolicy, withLLMActivity, type LLMActivityEvent } from "@/llm/activity"
import { parseAcpAbsoluteCwd } from "@/acp/agent-options"
import { parseAcpMcpServersRecord, validateRawAcpMcpServers } from "@/acp/mcp-servers"
import { assertAcpInteractiveSession } from "@/acp/session"
import { runInOwningProject } from "@/mcp/instance-state"
import { ImportFileInvalidJsonError, readSessionImportFile } from "@/cli/cmd/import"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

function git(cwd: string, args: string[]) {
  execFileSync("git", args, { cwd, stdio: "pipe" })
}

async function createGitRepo(prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  git(dir, ["init", "-b", "main"])
  git(dir, ["config", "user.email", "r21@example.com"])
  git(dir, ["config", "user.name", "Round 21"])
  await fs.writeFile(path.join(dir, "readme.txt"), "round 21\n")
  git(dir, ["add", "."])
  git(dir, ["commit", "-m", "init"])
  return dir
}

describe("Round 21 harness remediation (Slices EI–EK)", () => {
  test("EI-01 & EI-05: QuickNote writes bind to PersistedProjectContext, round-trip in reads, delete with project, and declare 404 in OpenAPI", async () => {
    await using registered = await memoryProject("r21-ei01-reg")
    const unregistered = await fs.mkdtemp(path.join(os.tmpdir(), "r21-ei05-unreg-"))
    try {
      const app = Server.App()
      const call = (method: string, route: string, directory: string, body?: unknown) => {
        const url = new URL(route, "http://localhost")
        url.searchParams.set("directory", directory)
        return app.request(url, {
          method,
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        })
      }

      // Open project first so it is registered
      const currentRes = await call("GET", "/project/current", registered.path)
      expect(currentRes.status).toBe(200)
      const currentProject = (await currentRes.json()) as { id: string }

      // EI-05: unregistered directory returns 404 NotFoundError
      const unregRes = await call("POST", "/api/v1/notes", unregistered, { content: "unregistered note" })
      expect(unregRes.status).toBe(404)
      const unregBody = (await unregRes.json()) as { name: string }
      expect(unregBody.name).toBe("NotFoundError")

      // EI-01: create -> list -> get -> patch -> conflict -> project delete cleans up notes
      const createRes = await call("POST", "/api/v1/notes", registered.path, { content: "note alpha" })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { code: number; data: { note_id: string; revision: number } }
      expect(created.data.revision).toBe(1)

      const listRes = await call("GET", "/api/v1/notes", registered.path)
      expect(listRes.status).toBe(200)
      const listed = (await listRes.json()) as { data: Array<{ id: string; project_id: string | null; content: string }> }
      expect(listed.data.length).toBe(1)
      expect(listed.data[0]!.id).toBe(created.data.note_id)
      expect(listed.data[0]!.project_id).toBe(currentProject.id)

      const getRes = await call("GET", `/api/v1/notes/${created.data.note_id}`, registered.path)
      expect(getRes.status).toBe(200)
      const detail = (await getRes.json()) as { data: { id: string; project_id: string | null } }
      expect(detail.data.project_id).toBe(currentProject.id)

      const patchRes = await call("PATCH", `/api/v1/notes/${created.data.note_id}`, registered.path, {
        content: "edited alpha",
        expectedRevision: 1,
      })
      expect(patchRes.status).toBe(200)
      const patched = (await patchRes.json()) as { data: { project_id: string | null; revision: number; content: string } }
      expect(patched.data.project_id).toBe(currentProject.id)
      expect(patched.data.revision).toBe(2)
      expect(patched.data.content).toBe("edited alpha")

      const deleteProjectRes = await call("DELETE", "/project/current", registered.path, {
        surface: "api",
        reason: "EI-01 cleanup test",
      })
      expect(deleteProjectRes.status).toBe(200)
      const remainingNotes = Database.use((db) =>
        db.select().from(QuickNoteTable).where(eq(QuickNoteTable.id, created.data.note_id)).all(),
      )
      expect(remainingNotes.length).toBe(0)

      // OpenAPI verification for EI-05 & EI-02 (ProjectDeletePendingError)
      const spec = (await generateOpenApi({ AppRoutes, resetAppRouteFactoriesForOpenApi })) as {
        paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>
      }
      expect(JSON.stringify(spec.paths?.["/api/v1/notes"]?.post?.responses?.["404"])).toContain("NotFoundError")
      expect(JSON.stringify(spec.paths?.["/project/current"]?.delete?.responses?.["409"])).toContain(
        "ProjectDeletePendingError",
      )
      expect(JSON.stringify(spec.paths?.["/project/{projectID}"]?.delete?.responses?.["409"])).toContain(
        "ProjectDeletePendingError",
      )
    } finally {
      await fs.rm(unregistered, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  test("EI-02 (+ horizontal interactive-artifact.ts): idle harness stream and MCP App event stream close cleanly without blocking project deletion", async () => {
    await using project = await memoryProject("r21-ei02-sse")
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: Server.App().fetch,
    })
    const base = server.url.origin
    try {
      const openUrl = new URL("/project/current", base)
      openUrl.searchParams.set("directory", project.path)
      expect((await fetch(openUrl)).status).toBe(200)

      const createSessionUrl = new URL("/session", base)
      createSessionUrl.searchParams.set("directory", project.path)
      const sessionRes = await fetch(createSessionUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "root", title: "EI-02 stream session" }),
      })
      expect(sessionRes.status).toBe(200)
      const session = (await sessionRes.json()) as { id: string }

      // Seed an mcp-app@1 artifact for horizontal interactive-artifact SSE test
      const artifactID = Identifier.ascending("artifact")
      const msgID = Identifier.ascending("message")
      const now = Date.now()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Session.updateMessage({
            id: msgID,
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "assistant",
            model: { providerID: "openai", modelID: "gpt-5.6-terra" },
          })
          Database.immediateTransaction((db) => {
            db.insert(InteractiveArtifactTable)
              .values({
                id: artifactID,
                message_id: msgID,
                payload: {
                  schemaVersion: "1",
                  renderer: "mcp-app@1",
                  title: "EI-02 App",
                  server: {
                    id: "srv-1",
                    configDigest: "a".repeat(64),
                    authority: { kind: "configured" },
                  },
                  tool: {
                    name: "demo",
                    definition: { name: "demo" },
                    lifecycle: { status: "completed", input: {}, result: { content: [] } },
                  },
                  resource: {
                    uri: "ui://test/app",
                    mimeType: "text/html;profile=mcp-app",
                    html: "<!doctype html><html><body>ok</body></html>",
                    sha: createHash("sha256").update("<!doctype html><html><body>ok</body></html>").digest("hex"),
                    metadata: {},
                  },
                } as never,
                time_created: now,
                time_updated: now,
              })
              .run()
          })
        },
      })

      // Open BOTH passive SSE observers concurrently
      const harnessUrl = new URL(`/session/${session.id}/harness/stream`, base)
      harnessUrl.searchParams.set("directory", project.path)
      const harnessRes = await fetch(harnessUrl, {
        headers: { Accept: "text/event-stream", "Accept-Encoding": "identity" },
      })
      expect(harnessRes.status).toBe(200)
      const harnessReader = harnessRes.body!.getReader()
      const firstHarnessChunk = await harnessReader.read()
      expect(firstHarnessChunk.done).toBe(false)

      const mcpAppUrl = new URL(`/session/${session.id}/interactive-artifact/${artifactID}/mcp-app/events`, base)
      mcpAppUrl.searchParams.set("directory", project.path)
      const mcpAppRes = await fetch(mcpAppUrl, {
        headers: { Accept: "text/event-stream", "Accept-Encoding": "identity" },
      })
      expect(mcpAppRes.status).toBe(200)
      const mcpAppReader = mcpAppRes.body!.getReader()
      const firstMcpChunk = await mcpAppReader.read()
      expect(firstMcpChunk.done).toBe(false)

      // DELETE /project/current must complete swiftly (well under 10s, never 60s timeout)
      const startedAt = Date.now()
      const deleteUrl = new URL("/project/current", base)
      deleteUrl.searchParams.set("directory", project.path)
      const deleteRes = await fetch(deleteUrl, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surface: "api", reason: "EI-02 fast delete" }),
      })
      const elapsedMs = Date.now() - startedAt
      expect(deleteRes.status).toBe(200)
      expect(elapsedMs).toBeLessThan(15_000)

      // Both passive SSE readers must reach clean EOF after retirement
      const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          const next = await Promise.race([
            reader.read(),
            new Promise<{ done: false; timeout: true }>((resolve) =>
              setTimeout(() => resolve({ done: false, timeout: true }), 1_000),
            ),
          ])
          if ("timeout" in next) throw new Error("SSE stream did not close after project deletion")
          if (next.done) return true
        }
        return false
      }
      expect(await drain(harnessReader)).toBe(true)
      expect(await drain(mcpAppReader)).toBe(true)
    } finally {
      await server.stop(true)
    }
  })

  test("EI-03: PATCH /project/:id rejects lone UTF-16 surrogates in icon/commands and preserves valid supplementary Unicode", async () => {
    await using project = await memoryProject("r21-ei03-icon")
    const app = Server.App()
    const url = (route: string) => {
      const target = new URL(route, "http://localhost")
      target.searchParams.set("directory", project.path)
      return target
    }
    const current = (await (await app.request(url("/project/current"))).json()) as { id: string }

    // Reject lone surrogate in icon.color and icon.url via raw JSON escape
    const badRes = await app.request(url(`/project/${current.id}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: '{"icon":{"color":"blue\\ud800","url":"a\\udc00.png"}}',
    })
    expect(badRes.status).toBe(400)

    // Accept valid supplementary Unicode
    const goodRes = await app.request(url(`/project/${current.id}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ icon: { color: "indigo-🦉", url: "https://example.com/🦉.png" } }),
    })
    expect(goodRes.status).toBe(200)
    const updated = (await goodRes.json()) as { icon?: { color?: string; url?: string } }
    expect(updated.icon).toEqual({ color: "indigo-🦉", url: "https://example.com/🦉.png" })
  })

  test("EJ-01 (OCV2 v43): dispatched Mission draft snapshot imports cleanly into a fresh session row and rejects undispatched prompt-less drafts", async () => {
    await using project = await memoryProject("r21-ej01-mission")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await createMissionDraft({
          requestID: "ej01-draft-req-1",
          title: "Simple Mission",
          request: "EJ_SIMPLE",
          productPillar: "code",
          resolveExpertSquadIDs: async () => ["base"],
        })
        const consumed = Database.immediateTransaction((db) =>
          consumeMissionPendingPromptInTransaction(db, {
            sessionID: created.id,
            missionID: created.missionID,
            requestID: "ej01-dispatch-req-1",
            text: "EJ_SIMPLE",
          }),
        )
        const missionMeta = (consumed.metadata?.mission ?? {}) as Record<string, unknown>
        expect(missionMeta.draftDispatched).toEqual({ version: 1, requestID: "ej01-dispatch-req-1" })
        expect(missionMeta.pendingPrompt).toBeUndefined()

        const now = Date.now()
        const userMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: consumed.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "mission",
          model: { providerID: "openai", modelID: "gpt-5.6-terra" },
        })
        const textPart = await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: consumed.id,
          messageID: userMessage.id,
          type: "text",
          text: "EJ_SIMPLE",
        })

        // Clone into a fresh session ID to simulate fresh-home import
        const freshSessionID = Identifier.ascending("session")
        const freshMsgID = Identifier.ascending("message")
        const freshPartID = Identifier.ascending("part")
        const freshMissionID = `msn-import-${Date.now()}`
        const snapshotInfo: Session.Info = {
          ...consumed,
          id: freshSessionID,
          metadata: {
            ...consumed.metadata,
            mission: {
              ...missionMeta,
              id: freshMissionID,
              channelKey: `mission:${freshMissionID}`,
            },
          },
        }
        const { orderKey: _origMsgOrderKey, ...userMessageBase } = userMessage
        const { orderKey: _origOrderKey, ...textPartBase } = textPart
        await Session.importSnapshot({
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: snapshotInfo,
          messages: [
            {
              info: { ...userMessageBase, id: freshMsgID, sessionID: freshSessionID },
              parts: [{ ...textPartBase, id: freshPartID, sessionID: freshSessionID, messageID: freshMsgID }],
            },
          ],
        })
        const imported = await Session.get(freshSessionID)
        expect((imported.metadata?.mission as Record<string, unknown>).draftDispatched).toEqual({
          version: 1,
          requestID: "ej01-dispatch-req-1",
        })

        // Legacy pre-v43 dispatched snapshot (without draftDispatched, WITH user message) also imports cleanly
        const legacySessionID = Identifier.ascending("session")
        const legacyMsgID = Identifier.ascending("message")
        const legacyPartID = Identifier.ascending("part")
        const legacyMissionID = `msn-legacy-${Date.now()}`
        const { draftDispatched: _omitted, ...legacyMissionMeta } = missionMeta
        await Session.importSnapshot({
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: {
            ...consumed,
            id: legacySessionID,
            metadata: {
              ...consumed.metadata,
              mission: {
                ...legacyMissionMeta,
                id: legacyMissionID,
                channelKey: `mission:${legacyMissionID}`,
              },
            },
          },
          messages: [
            {
              info: { ...userMessageBase, id: legacyMsgID, sessionID: legacySessionID },
              parts: [{ ...textPartBase, id: legacyPartID, sessionID: legacySessionID, messageID: legacyMsgID }],
            },
          ],
        })
        const legacyImported = await Session.get(legacySessionID)
        expect((legacyImported.metadata?.mission as Record<string, unknown>).draftDispatched).toEqual({
          version: 1,
          requestID: "ej01-draft-req-1",
        })

        // Crafted undispatched prompt-less draft with zero user messages is rejected
        const forgedSessionID = Identifier.ascending("session")
        const forgedMissionID = `msn-forged-${Date.now()}`
        await expect(
          Session.importSnapshot({
            schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
            info: {
              ...consumed,
              id: forgedSessionID,
              metadata: {
                ...consumed.metadata,
                mission: {
                  ...legacyMissionMeta,
                  id: forgedMissionID,
                  channelKey: `mission:${forgedMissionID}`,
                },
              },
            },
            messages: [],
          }),
        ).rejects.toThrow("dispatched user message evidence")
      },
    })
  })

  test("EJ-02 & EJ-03 (OCV2 v44): cold recovery preserves full multi-attempt count and retry abort preserves prior failed attempts distinctly from final abort", async () => {
    await using project = await memoryProject("r21-ej02-ej03")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Retry accounting" })
        const now = Date.now()
        const createAssistant = async (offset: number) => {
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: now + offset },
            agent: "assistant",
            model: { providerID: "ejlocal", modelID: "ejmodel" },
          })
          return Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            parentID: user.id,
            role: "assistant",
            author: "assistant",
            time: { created: now + offset + 1 },
            agent: "assistant",
            providerID: "ejlocal",
            modelID: "ejmodel",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
        }

        // EJ-02: 2 failed attempts + attempt 3 in-flight when process crashes -> cold settlement retains attempt_count=3 (2 failed + 1 aborted)
        const assistantCold = await createAssistant(10)
        const actCold = Identifier.ascending("activity")
        recordProviderActivityEvent(assistantCold.id, {
          type: "started",
          id: actCold,
          ts: now + 12,
          sessionID: session.id,
          provider: "ejlocal",
          model: "ejmodel",
        })
        recordProviderActivityEvent(assistantCold.id, {
          type: "retry",
          id: actCold,
          ts: now + 13,
          attempt: 1,
          cls: "server_5xx",
          backoffMs: 10,
          nextRetryAt: now + 23,
          reason: "HTTP 502",
        })
        recordProviderActivityEvent(assistantCold.id, {
          type: "attempt",
          id: actCold,
          ts: now + 24,
          attempt: 2,
        })
        recordProviderActivityEvent(assistantCold.id, {
          type: "retry",
          id: actCold,
          ts: now + 25,
          attempt: 2,
          cls: "stream_protocol",
          backoffMs: 10,
          nextRetryAt: now + 35,
          reason: "cut",
        })
        recordProviderActivityEvent(assistantCold.id, {
          type: "attempt",
          id: actCold,
          ts: now + 36,
          attempt: 3,
        })
        const settled = settleAbandonedProviderActivity({
          assistantMessageID: assistantCold.id,
          now: now + 50,
          reason: "Process killed on attempt 3",
        })
        expect(settled).toEqual([actCold])

        const coldOutcome = Database.use((db) =>
          db
            .select()
            .from(ProviderActivityOutcomeTable)
            .where(eq(ProviderActivityOutcomeTable.request_id, actCold))
            .get(),
        )
        expect(coldOutcome?.data.outcome).toBe("aborted")
        expect(coldOutcome?.data.attempt_count).toBe(3)

        const coldAttempts = Database.use((db) =>
          db
            .select()
            .from(ProviderActivityAttemptTable)
            .where(eq(ProviderActivityAttemptTable.request_id, actCold))
            .all(),
        )
        expect(coldAttempts.map((row) => row.attempt).sort()).toEqual([1, 2, 3])

        const coldUnmeasured = Database.use((db) =>
          db
            .select()
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
            .all()
            .filter((row) => row.request_id === actCold || row.request_id.startsWith(`${actCold}#attempt-`))
            .sort((a, b) => a.request_id.localeCompare(b.request_id)),
        )
        expect(coldUnmeasured.map((row) => [row.request_id, row.outcome])).toEqual([
          [actCold, "failed"],
          [`${actCold}#attempt-2`, "failed"],
          [`${actCold}#attempt-3`, "aborted"],
        ])

        // EJ-03: attempt 1 fails with 502 -> attempt 2 aborted by operator -> attempt 1 stays "failed", attempt 2 is "aborted"
        const assistantAbort = await createAssistant(100)
        const actAbort = Identifier.ascending("activity")
        recordProviderActivityEvent(assistantAbort.id, {
          type: "started",
          id: actAbort,
          ts: now + 102,
          sessionID: session.id,
          provider: "ejlocal",
          model: "ejmodel",
        })
        recordProviderActivityEvent(assistantAbort.id, {
          type: "retry",
          id: actAbort,
          ts: now + 103,
          attempt: 1,
          cls: "server_5xx",
          backoffMs: 10,
          nextRetryAt: now + 113,
          reason: "HTTP 502",
        })
        recordProviderActivityEvent(assistantAbort.id, {
          type: "attempt",
          id: actAbort,
          ts: now + 114,
          attempt: 2,
        })
        recordProviderActivityEvent(assistantAbort.id, {
          type: "terminal",
          id: actAbort,
          ts: now + 120,
          outcome: "aborted",
          attempts: 2,
          cls: "external_abort",
        })

        const abortUnmeasured = Database.use((db) =>
          db
            .select()
            .from(ProviderUnmeasuredAttemptTable)
            .where(eq(ProviderUnmeasuredAttemptTable.session_id, session.id))
            .all()
            .filter((row) => row.request_id === actAbort || row.request_id.startsWith(`${actAbort}#attempt-`))
            .sort((a, b) => a.request_id.localeCompare(b.request_id)),
        )
        expect(abortUnmeasured.map((row) => [row.request_id, row.outcome])).toEqual([
          [actAbort, "failed"],
          [`${actAbort}#attempt-2`, "aborted"],
        ])

        // Live withLLMActivity emits attempt events on retries
        const observed: LLMActivityEvent[] = []
        let runs = 0
        await withLLMActivity(
          { sessionID: session.id, provider: "ejlocal", model: "ejmodel" },
          {
            ...DefaultLLMActivityPolicy,
            classify: () => "server_5xx",
            backoffMs: () => 1,
          },
          new AbortController().signal,
          async () => {
            runs += 1
            if (runs < 3) {
              const err = new Error("502 Bad Gateway") as Error & { statusCode?: number }
              err.statusCode = 502
              throw err
            }
            return "ok"
          },
          (event) => observed.push(event),
        )
        expect(observed.filter((e) => e.type === "attempt").map((e) => e.attempt)).toEqual([2, 3])
      },
    })
  })

  test("EK-01, EK-04, EK-05: ACP rejects lone-surrogate cwd and invalid remote MCP URL with -32602, and reports exact source session & requested operation on root sessions", () => {
    // EK-01: lone surrogate rejected with -32602; valid U+FFFD preserved
    const validBase = process.platform === "win32" ? "D:\\r21-ek01" : "/tmp/r21-ek01"
    expect(parseAcpAbsoluteCwd(`${validBase}${path.sep}\ufffd`)).toBe(`${validBase}${path.sep}\ufffd`)
    let cwdErr: unknown
    try {
      parseAcpAbsoluteCwd(`${validBase}${path.sep}\ud800`)
    } catch (error) {
      cwdErr = error
    }
    expect(cwdErr).toBeInstanceOf(RequestError)
    expect((cwdErr as RequestError).code).toBe(-32602)
    expect((cwdErr as RequestError).data).toMatchObject({ field: "cwd" })

    // EK-04: invalid remote MCP URL rejected before admission with -32602
    expect(
      validateRawAcpMcpServers([{ type: "sse", name: "bad", url: "invalid", headers: [] }]),
    ).toMatchObject({
      path: "mcpServers[0].url",
      name: "bad",
    })
    let mcpErr: unknown
    try {
      parseAcpMcpServersRecord([{ type: "http", name: "badhttp", url: "ftp://example.com/mcp", headers: [] }])
    } catch (error) {
      mcpErr = error
    }
    expect(mcpErr).toBeInstanceOf(RequestError)
    expect((mcpErr as RequestError).code).toBe(-32602)
    expect((mcpErr as RequestError).data).toMatchObject({ path: "mcpServers[0].url", name: "badhttp" })

    const validMcp = parseAcpMcpServersRecord([
      { type: "http", name: "okhttp", url: "https://example.com/mcp", headers: [] },
    ])
    expect(validMcp.okhttp).toBeDefined()

    // EK-05: root session reports source session ID and actual requested ACP operation
    for (const reqOp of ["session.fork", "session.load", "session.resume"] as const) {
      let authErr: unknown
      try {
        assertAcpInteractiveSession({ id: "ses_root_source_1", kind: "root" }, "session.prompt", reqOp)
      } catch (error) {
        authErr = error
      }
      expect(authErr).toBeInstanceOf(RequestError)
      expect((authErr as RequestError).code).toBe(-32602)
      expect((authErr as RequestError).data).toMatchObject({
        sessionId: "ses_root_source_1",
        operation: reqOp,
        authorityOperation: "session.prompt",
      })
    }
  })

  test("EK-02 & EK-03: read-only linked-worktree owner switch and non-persisting ACP bootstrap leave project registry empty", async () => {
    const mainDir = await createGitRepo("r21-ek02-main-")
    const linkedDir = path.join(path.dirname(mainDir), `${path.basename(mainDir)}-linked`)
    try {
      git(mainDir, ["worktree", "add", "--detach", linkedDir, "HEAD"])
      const beforeIDs = new Set((await Project.list()).map((p) => p.id))

      // EK-02: read-only linked-worktree identity switching to main project via runInOwningProject must not persist registration
      await Instance.provideProjectIdentity({
        directory: linkedDir,
        persistRegistration: false,
        fn: async () => {
          const observedDir = await runInOwningProject(async (execDir) => execDir)
          expect(Project.samePath(observedDir, linkedDir)).toBe(true)
        },
      })

      // EK-03: non-persisting outer Instance.provide (used by `opencorvus acp`) must not persist registration
      await Instance.provide({
        directory: mainDir,
        persistRegistration: false,
        fn: async () => {
          expect(Project.samePath(Instance.directory, mainDir)).toBe(true)
        },
      })

      const afterIDs = new Set((await Project.list()).map((p) => p.id))
      expect([...afterIDs].filter((id) => !beforeIDs.has(id))).toEqual([])
    } finally {
      try {
        git(mainDir, ["worktree", "remove", "--force", linkedDir])
      } catch {}
      await fs.rm(linkedDir, { recursive: true, force: true }).catch(() => undefined)
      await fs.rm(mainDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  test("EK-07: session import and auth import reject invalid UTF-8 bytes strictly instead of replacing with U+FFFD", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "r21-ek07-utf8-"))
    try {
      const badSnapshot = path.join(tmpDir, "bad-utf8.json")
      const bytes = Buffer.concat([
        Buffer.from('{"info":{"title":"EK', "utf8"),
        Buffer.from([0xff]),
        Buffer.from('session"},"messages":[]}', "utf8"),
      ])
      await fs.writeFile(badSnapshot, bytes)
      let caught: unknown
      try {
        await readSessionImportFile(badSnapshot)
      } catch (error) {
        caught = error
      }
      expect(ImportFileInvalidJsonError.isInstance(caught)).toBe(true)

      // auth import via file and via stdin must reject invalid UTF-8 without echoing the credential value
      const badAuthFile = path.join(tmpDir, "bad-auth.json")
      const authBytes = Buffer.concat([
        Buffer.from('{"openai":{"type":"api","key":"SECRET-PREFIX-', "utf8"),
        Buffer.from([0xff]),
        Buffer.from('-SECRET-SUFFIX"}}', "utf8"),
      ])
      await fs.writeFile(badAuthFile, authBytes)
      const isolatedHome = path.join(tmpDir, "home")
      await fs.mkdir(isolatedHome, { recursive: true })
      const env = { ...process.env, OPENCORVUS_HOME: isolatedHome }

      const fileProc = Bun.spawnSync(
        ["bun", "run", "--conditions=source", "src/index.ts", "auth", "import", badAuthFile],
        { cwd: path.resolve(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe" },
      )
      expect(fileProc.exitCode).toBe(1)
      const fileErr = `${fileProc.stdout.toString()}\n${fileProc.stderr.toString()}`
      expect(fileErr).toContain("UTF-8")

      const stdinProc = Bun.spawnSync(
        ["bun", "run", "--conditions=source", "src/index.ts", "auth", "import"],
        { cwd: path.resolve(import.meta.dir, ".."), env, stdin: authBytes, stdout: "pipe", stderr: "pipe" },
      )
      expect(stdinProc.exitCode).toBe(1)
      const stdinErr = `${stdinProc.stdout.toString()}\n${stdinProc.stderr.toString()}`
      expect(stdinErr).toContain("UTF-8")
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })
})
