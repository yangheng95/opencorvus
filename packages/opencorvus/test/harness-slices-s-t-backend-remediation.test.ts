import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Pty } from "../src/pty"
import { Server } from "../src/server/server"
import { Session } from "../src/session"
import { Database } from "../src/storage/db"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { UsageLedger } from "../src/usage"
import { readSessionStats } from "../src/usage/session-stats"
import { listArtifactSpace } from "../src/artifact-space/query"
import { publishInteractiveArtifact } from "../src/interactive-artifact/persist"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const model = { providerID: "slice-st-provider", modelID: "flash" }
const tokens = { input: 20, output: 10, reasoning: 0, cache: { read: 40, write: 10 }, total: 80 }

async function seedSessionWithUsage(
  projectPath: string,
  title: string,
  toolName = "read",
  metadata?: Session.Info["metadata"],
) {
  return Instance.provide({
    directory: projectPath,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title, ...(metadata ? { metadata } : {}) })
      const now = Date.now() - 50
      const userID = Identifier.ascending("message")
      await Session.persistMessage({
        info: { id: userID, sessionID: session.id, role: "user", author: "user", agent: "chat", model, time: { created: now } },
        parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", text: title }],
      })
      const assistantID = Identifier.ascending("message")
      await Session.persistMessage({
        info: {
          id: assistantID,
          parentID: userID,
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          agent: "chat",
          ...model,
          path: { cwd: projectPath, root: projectPath },
          time: { created: now + 1, completed: now + 5 },
          cost: 0.25,
          tokens,
          finish: "stop",
        },
        parts: [
          {
            id: Identifier.ascending("part"),
            messageID: assistantID,
            sessionID: session.id,
            type: "tool",
            callID: `call-${session.id}`,
            tool: toolName,
            state: {
              status: "completed",
              input: { filePath: "notes.md" },
              output: "ok",
              title: "Read notes",
              metadata: {},
              time: { start: now + 2, end: now + 4 },
            },
          },
        ],
      })
      UsageLedger.record({
        ...model,
        sessionID: session.id,
        purpose: "session",
        tokens,
        costUSD: 0.25,
        billing: { status: "priced" },
      })
      return { session, userID, assistantID }
    },
  })
}

describe("Slices S-T backend & CLI remediation contracts", () => {
  test("S-01: readSessionStats excludes tombstoned deleted sessions while keeping live and archived sessions", async () => {
    await using project = await memoryProject("slice-s01")
    const active = await seedSessionWithUsage(project.path, "Active session", "read")
    const archived = await seedSessionWithUsage(project.path, "Archived session", "write")
    const deleted = await seedSessionWithUsage(project.path, "Deleted tombstone session", "bash", {
      conversation: { experience: "work", surface: "right-sidebar" },
    })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Session.setArchived({ sessionID: archived.session.id, time: Date.now() })
      },
    })

    // Record authoritative tombstone event matching deleted session retention contract
    // (keeps session, message, and provider_usage_event rows in SQLite just like tombstoned DELETE /session/:id)
    Database.transaction((db) => {
      db.insert(ProtocolEventTable)
        .values({
          id: Identifier.ascending("protocol_event"),
          kind: "event",
          type: "session.deleted",
          aggregate_type: "session",
          aggregate_id: deleted.session.id,
          project_id: active.session.projectID,
          session_id: null,
          source: "test.slice-s01",
          seq: 1,
          emitted_at: Date.now(),
          payload: {},
        })
        .run()
    })

    // Confirm direct public session read treats the tombstoned session as deleted (404)
    const getDeleted = await Server.App().request(
      `/session/${encodeURIComponent(deleted.session.id)}?directory=${encodeURIComponent(project.path)}`,
    )
    expect(getDeleted.status).toBe(404)

    const stats = readSessionStats({ projectID: active.session.projectID })
    expect(stats.totalSessions).toBe(2)
    expect(stats.totalMessages).toBe(4)
    expect(stats.summary.calls).toBe(2)
    expect(stats.summary.tokens.total).toBe(160)
    expect(stats.tokensPerSession).toBe(80)
    expect(stats.tools).toEqual([
      { tool: "read", count: 1 },
      { tool: "write", count: 1 },
    ])
  }, 60_000)

  test("S-02 & S-03: Unicode case-insensitive search and explicit archived filtering agree across /session, /session/global, and Artifact Space", async () => {
    await using project = await memoryProject("slice-s02-s03")
    const unicodeActive = await seedSessionWithUsage(project.path, "Astra Ångström ΑΘΗΝΑ Active")
    const unicodeArchived = await seedSessionWithUsage(project.path, "Astra Ångström Archived")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Session.setArchived({ sessionID: unicodeArchived.session.id, time: Date.now() })
        await publishInteractiveArtifact({
          sessionID: unicodeActive.session.id,
          messageID: unicodeActive.assistantID,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "Ångström ΑΘΗΝΑ Report",
            markdown: "# Summary\nUnicode search contract.",
          },
        })
      },
    })

    const dirQuery = `directory=${encodeURIComponent(project.path)}`

    for (const term of ["ASTRA", "Ångström", "ångström", "ΑΘΗΝΑ", "αθηνα"]) {
      const encoded = encodeURIComponent(term)
      const projectRes = await Server.App().request(`/session?${dirQuery}&search=${encoded}&archived=false`)
      expect(projectRes.status).toBe(200)
      const projectRows = (await projectRes.json()) as Array<{ id: string }>
      expect(projectRows.map((row) => row.id)).toEqual([unicodeActive.session.id])

      const globalRes = await Server.App().request(`/session/global?${dirQuery}&search=${encoded}&archived=false`)
      expect(globalRes.status).toBe(200)
      const globalRows = (await globalRes.json()) as Array<{ id: string }>
      expect(globalRows.map((row) => row.id)).toEqual([unicodeActive.session.id])
    }

    // Explicit archived=true and omitted archived on GET /session both include archived sessions
    const withArchivedTrue = await Server.App().request(
      `/session?${dirQuery}&search=${encodeURIComponent("ångström")}&archived=true`,
    )
    expect(withArchivedTrue.status).toBe(200)
    const archivedTrueIDs = ((await withArchivedTrue.json()) as Array<{ id: string }>).map((row) => row.id).sort()
    expect(archivedTrueIDs).toEqual([unicodeActive.session.id, unicodeArchived.session.id].sort())

    const withArchivedOmitted = await Server.App().request(
      `/session?${dirQuery}&search=${encodeURIComponent("ångström")}`,
    )
    expect(withArchivedOmitted.status).toBe(200)
    const archivedOmittedIDs = ((await withArchivedOmitted.json()) as Array<{ id: string }>)
      .map((row) => row.id)
      .sort()
    expect(archivedOmittedIDs).toEqual([unicodeActive.session.id, unicodeArchived.session.id].sort())

    // Artifact Space search also resolves lowercase Unicode terms
    for (const term of ["ångström", "αθηνα"]) {
      const page = listArtifactSpace({ directory: project.path, search: term })
      expect(page.items.map((item) => item.title)).toEqual(["Ångström ΑΘΗΝΑ Report"])
    }
  }, 60_000)

  test("S-05: Pty.CreateInput and Pty.UpdateInput share trimmed nonblank Title validation", async () => {
    expect(Pty.CreateInput.parse({ profileID: "cmd", title: "  Dev Shell  " }).title).toBe("Dev Shell")
    expect(Pty.UpdateInput.parse({ title: "  Renamed Shell  " }).title).toBe("Renamed Shell")
    expect(Pty.CreateInput.parse({ profileID: "cmd" }).title).toBeUndefined()

    const createBlank = Pty.CreateInput.safeParse({ profileID: "cmd", title: "   " })
    const updateBlank = Pty.UpdateInput.safeParse({ title: "   " })
    expect(createBlank.success).toBe(false)
    expect(updateBlank.success).toBe(false)

    await using project = await memoryProject("slice-s05")
    const res = await Server.App().request(`/pty?directory=${encodeURIComponent(project.path)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileID: "cmd", title: "   " }),
    })
    expect(res.status).toBe(400)
  }, 60_000)
})
