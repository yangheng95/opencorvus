import { describe, expect, test } from "bun:test"
import Ajv from "ajv"
import path from "node:path"
import fs from "node:fs/promises"
import { tmpdir } from "./fixture/fixture"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { SessionControl } from "../src/session/control"
import { Identifier } from "../src/id/id"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"
import { formatSessionDisplayTitle, formatSessionJSON, formatSessionTable } from "../src/cli/cmd/session"

async function cleanupInstances() {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

async function createStreamingMockProviderServer(options?: {
  compactionDelayMs?: number
  longCompactionSummary?: boolean
}) {
  const requests: Array<{ model: string; promptText: string; isCompaction: boolean }> = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as {
          stream?: boolean
          model?: string
          messages?: Array<{ role?: string; content?: unknown }>
        }
        expect(body.stream).toBe(true)
        const promptText = JSON.stringify(body.messages ?? [])
        const isCompaction =
          promptText.includes("Provide a detailed prompt for continuing our conversation above") ||
          promptText.includes("You are a helpful AI assistant tasked with summarizing conversations")
        requests.push({ model: String(body.model ?? ""), promptText, isCompaction })

        if (isCompaction && options?.compactionDelayMs) {
          await Bun.sleep(options.compactionDelayMs)
        }

        let replyText = "BI-OK-DEFAULT"
        if (isCompaction && options?.longCompactionSummary) {
          replyText =
            "Expanded summary that intentionally exceeds the original short conversation size so compaction triggers not_smaller: " +
            "detailed context preservation block ".repeat(40)
        } else if (promptText.includes("BI-POST-COMPACTION-MSG")) {
          replyText = "BI-POST-COMPACTION-REPLY"
        } else if (promptText.includes("BI-CONCURRENT-ORDINARY-MSG")) {
          replyText = "BI-CONCURRENT-ORDINARY-REPLY"
        } else if (promptText.includes("BI-INITIAL-COMMAND-MSG")) {
          replyText = "BI-INITIAL-COMMAND-REPLY"
        }

        const encoder = new TextEncoder()
        const chunks = [
          `data: ${JSON.stringify({
            id: `chatcmpl-bi-${requests.length}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "atlas",
            choices: [{ index: 0, delta: { role: "assistant", content: replyText }, finish_reason: null }],
          })}\n\n`,
          `data: ${JSON.stringify({
            id: `chatcmpl-bi-${requests.length}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "atlas",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 42,
              completion_tokens: isCompaction && options?.longCompactionSummary ? 420 : 14,
              total_tokens: isCompaction && options?.longCompactionSummary ? 462 : 56,
              prompt_tokens_details: { cached_tokens: 6 },
            },
          })}\n\n`,
          "data: [DONE]\n\n",
        ]
        return new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
              controller.close()
            },
          }),
          {
            headers: {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
            },
          },
        )
      }
      return new Response("Not Found", { status: 404 })
    },
  })
  return { server, baseUrl: `http://127.0.0.1:${server.port}/v1`, requests }
}

describe("Slices BI-BJ Astra real-machine remediation contracts", () => {
  test("BI-01: archived Chat rejects /command, /init, and /shell with 400 SessionInboxEditUnsupportedError while preserving pre-archive messageID replay", async () => {
    const mock = await createStreamingMockProviderServer()
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bi/atlas",
        enabled_providers: ["bi"],
        command: {
          ping: {
            template: "BI-INITIAL-COMMAND-MSG $ARGUMENTS",
            description: "Ping command for BI-01 archive verification",
          },
        },
        provider: {
          bi: {
            name: "BI Mock",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bi-test-key" },
            models: {
              atlas: {
                name: "Atlas BI",
                tool_call: true,
                reasoning: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      },
    })
    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }

      const createRes = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "BI-01 archived session contract" }),
      })
      expect(createRes.status).toBe(200)
      const session = (await createRes.json()) as { id: string }

      // Execute one command before archiving with an explicit messageID so we can verify idempotent replay afterward.
      const preArchiveMessageID = Identifier.ascending("message")
      const initialCommandRes = await app.request(`/session/${session.id}/command`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: preArchiveMessageID,
          command: "ping",
          arguments: "pre-archive",
          model: "bi/atlas",
        }),
      })
      expect(initialCommandRes.status).toBe(200)
      const initialBody = (await initialCommandRes.json()) as {
        info: { id: string }
        parts: Array<{ type: string; text?: string }>
      }
      expect(initialBody.parts.some((part) => part.type === "text" && part.text?.includes("BI-INITIAL-COMMAND-REPLY"))).toBe(true)
      const requestsBeforeArchive = mock.requests.length
      expect(requestsBeforeArchive).toBeGreaterThanOrEqual(1)

      // Archive the session.
      const archiveRes = await app.request(`/session/${session.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ time: { archived: Date.now() } }),
      })
      expect(archiveRes.status).toBe(200)

      // 1. New /command on archived Chat must fail cleanly with 400 SessionInboxEditUnsupportedError.
      const archivedCommandRes = await app.request(`/session/${session.id}/command`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          command: "ping",
          arguments: "after-archive",
          model: "bi/atlas",
        }),
      })
      expect(archivedCommandRes.status).toBe(400)
      const archivedCommandBody = (await archivedCommandRes.json()) as { name: string; data: { sessionID: string } }
      expect(archivedCommandBody.name).toBe("SessionInboxEditUnsupportedError")
      expect(archivedCommandBody.data.sessionID).toBe(session.id)

      // 2. /init on archived Chat must fail cleanly with 400 SessionInboxEditUnsupportedError.
      const archivedInitRes = await app.request(`/session/${session.id}/init`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          providerID: "bi",
          modelID: "atlas",
          messageID: Identifier.ascending("message"),
        }),
      })
      expect(archivedInitRes.status).toBe(400)
      const archivedInitBody = (await archivedInitRes.json()) as { name: string; data: { sessionID: string } }
      expect(archivedInitBody.name).toBe("SessionInboxEditUnsupportedError")
      expect(archivedInitBody.data.sessionID).toBe(session.id)

      // 3. /shell on archived Chat must fail cleanly with 400 SessionInboxEditUnsupportedError without executing the shell command.
      const shellMarker = path.join(tmp.path, "bi01-shell-marker.txt")
      const sentinel = "saved before the archived shell request\n"
      await fs.writeFile(shellMarker, sentinel)
      const archivedShellRes = await app.request(`/session/${session.id}/shell`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          agent: "build",
          command: `echo archived-run > "${shellMarker}"`,
          model: { providerID: "bi", modelID: "atlas" },
        }),
      })
      expect(archivedShellRes.status).toBe(400)
      const archivedShellBody = (await archivedShellRes.json()) as { name: string; data: { sessionID: string } }
      expect(archivedShellBody.name).toBe("SessionInboxEditUnsupportedError")
      expect(archivedShellBody.data.sessionID).toBe(session.id)
      expect(await fs.readFile(shellMarker, "utf8")).toBe(sentinel)

      // 4. Replaying the already-accepted pre-archive messageID converges cleanly to the original reply without invoking the provider again.
      const replayRes = await app.request(`/session/${session.id}/command`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: preArchiveMessageID,
          command: "ping",
          arguments: "pre-archive",
          model: "bi/atlas",
        }),
      })
      expect(replayRes.status).toBe(200)
      const replayBody = (await replayRes.json()) as { info: { id: string } }
      expect(replayBody.info.id).toBe(initialBody.info.id)
      expect(mock.requests.length).toBe(requestsBeforeArchive)
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
      mock.server.stop(true)
    }
  })

  test("BI-02: concurrent failing manual_summarize calls settle cleanly and allow subsequent and concurrent ordinary messages to succeed", async () => {
    const mock = await createStreamingMockProviderServer({
      compactionDelayMs: 120,
      longCompactionSummary: true,
    })
    await using tmp = await tmpdir({
      git: true,
      config: {
        model: "bi/atlas",
        enabled_providers: ["bi"],
        provider: {
          bi: {
            name: "BI Mock",
            npm: "@ai-sdk/openai-compatible",
            api: mock.baseUrl,
            options: { apiKey: "bi-test-key" },
            models: {
              atlas: {
                name: "Atlas BI",
                tool_call: true,
                reasoning: true,
                limit: { context: 128000, output: 16384 },
              },
            },
          },
        },
      },
    })
    try {
      const app = Server.App()
      const headers = {
        "content-type": "application/json",
        "x-opencorvus-directory": tmp.path,
      }

      const createRes = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "BI-02 concurrent summarize convergence" }),
      })
      expect(createRes.status).toBe(200)
      const session = (await createRes.json()) as { id: string }

      // Seed one short conversation turn so compaction summary triggers CompactionSummaryInvalidError(not_smaller).
      const seedRes = await app.request(`/session/${session.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          model: { providerID: "bi", modelID: "atlas" },
          parts: [{ type: "text", text: "Hi" }],
        }),
      })
      expect(seedRes.status).toBe(200)

      // Fire two concurrent manual_summarize calls; both must converge to 200 false and drain all pending controls.
      const [sum1Res, sum2Res] = await Promise.all([
        app.request(`/session/${session.id}/summarize`, {
          method: "POST",
          headers,
          body: JSON.stringify({ providerID: "bi", modelID: "atlas" }),
        }),
        app.request(`/session/${session.id}/summarize`, {
          method: "POST",
          headers,
          body: JSON.stringify({ providerID: "bi", modelID: "atlas" }),
        }),
      ])
      expect(sum1Res.status).toBe(200)
      expect(sum2Res.status).toBe(200)
      expect(await sum1Res.json()).toBe(false)
      expect(await sum2Res.json()).toBe(false)

      // Verify zero pending session_control rows remain in SQLite for this session.
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const pendingControls = SessionControl.list(session.id).filter((row) => row.status === "pending")
          expect(pendingControls).toEqual([])
        },
      })

      // Immediately following ordinary message must succeed cleanly with 200 and its own reply.
      const nextMsgRes = await app.request(`/session/${session.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          model: { providerID: "bi", modelID: "atlas" },
          parts: [{ type: "text", text: "BI-POST-COMPACTION-MSG" }],
        }),
      })
      expect(nextMsgRes.status).toBe(200)
      const nextMsgBody = (await nextMsgRes.json()) as {
        parts: Array<{ type: string; text?: string }>
      }
      expect(nextMsgBody.parts.some((part) => part.type === "text" && part.text?.includes("BI-POST-COMPACTION-REPLY"))).toBe(true)

      // Now run a failing manual_summarize concurrently with an ordinary user message on a fresh short session:
      // summary returns 200 false while the concurrent ordinary message returns 200 with its own reply.
      const createRes2 = await app.request("/session", {
        method: "POST",
        headers,
        body: JSON.stringify({ kind: "assistant", title: "BI-02 concurrent summary + ordinary message" }),
      })
      expect(createRes2.status).toBe(200)
      const session2 = (await createRes2.json()) as { id: string }

      const seedRes2 = await app.request(`/session/${session2.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          model: { providerID: "bi", modelID: "atlas" },
          parts: [{ type: "text", text: "Hi" }],
        }),
      })
      expect(seedRes2.status).toBe(200)

      const sumConcurrentPromise = app.request(`/session/${session2.id}/summarize`, {
        method: "POST",
        headers,
        body: JSON.stringify({ providerID: "bi", modelID: "atlas" }),
      })
      await Bun.sleep(25)
      const msgConcurrentPromise = app.request(`/session/${session2.id}/message`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messageID: Identifier.ascending("message"),
          model: { providerID: "bi", modelID: "atlas" },
          parts: [{ type: "text", text: "BI-CONCURRENT-ORDINARY-MSG" }],
        }),
      })
      const [sumConcurrentRes, msgConcurrentRes] = await Promise.all([sumConcurrentPromise, msgConcurrentPromise])
      expect(sumConcurrentRes.status).toBe(200)
      expect(await sumConcurrentRes.json()).toBe(false)
      expect(msgConcurrentRes.status).toBe(200)
      const msgConcurrentBody = (await msgConcurrentRes.json()) as {
        parts: Array<{ type: string; text?: string }>
      }
      expect(
        msgConcurrentBody.parts.some((part) => part.type === "text" && part.text?.includes("BI-CONCURRENT-ORDINARY-REPLY")),
      ).toBe(true)

      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const pendingAfter = SessionControl.list(session2.id).filter((row) => row.status === "pending")
          expect(pendingAfter).toEqual([])
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
      mock.server.stop(true)
    }
  })

  test("BI-03: OpenAPI PATCH /session/{sessionID} 409 schema validates both MissionSessionAuthorityError and TaskCancellationIncompleteError", async () => {
    const app = Server.App()
    const docRes = await app.request("/doc")
    expect(docRes.status).toBe(200)
    const openapi = (await docRes.json()) as {
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> }>>
      components?: { schemas?: Record<string, unknown> }
    }
    const patch409Schema =
      openapi.paths["/session/{sessionID}"]?.patch?.responses?.["409"]?.content?.["application/json"]?.schema
    expect(patch409Schema).toBeDefined()

    const ajv = new Ajv({ strict: false })
    if (openapi.components?.schemas) {
      for (const [name, schema] of Object.entries(openapi.components.schemas)) {
        ajv.addSchema(schema as object, `#/components/schemas/${name}`)
      }
    }
    const validate = ajv.compile(patch409Schema as object)

    expect(
      validate({
        name: "MissionSessionAuthorityError",
        data: { message: "Mission session cannot be archived via public session route" },
      }),
    ).toBe(true)

    expect(
      validate({
        name: "TaskCancellationIncompleteError",
        data: { message: "Active descendant task could not be cancelled before archiving" },
      }),
    ).toBe(true)
  })

  test("BI-05: session CLI formatting exposes archived timestamp and badge, and Session.list({ archived: false }) returns active sessions only", async () => {
    await using tmp = await tmpdir({ git: true })
    try {
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const active = await Session.create({ kind: "assistant", title: "BI-05 Active Root" })
          const archived = await Session.create({ kind: "assistant", title: "BI-05 Archived Root" })
          const archivedAt = Date.now()
          await Session.setArchived({ sessionID: archived.id, time: archivedAt })

          const allRoots = [...Session.list({ roots: true, archived: true })]
          const activeOnly = [...Session.list({ roots: true, archived: false })]

          expect(allRoots.map((s) => s.id).sort()).toEqual([active.id, archived.id].sort())
          expect(activeOnly.map((s) => s.id)).toEqual([active.id])

          const parsedJson = JSON.parse(formatSessionJSON(allRoots, Session.forkLineage)) as Array<{
            id: string
            title: string
            updated: number
            created: number
            projectId: string
            directory: string
            archived?: number
          }>
          const archivedJson = parsedJson.find((item) => item.id === archived.id)
          const activeJson = parsedJson.find((item) => item.id === active.id)
          expect(archivedJson?.archived).toBe(archivedAt)
          expect(activeJson).toEqual({
            id: active.id,
            title: active.title,
            updated: active.time.updated,
            created: active.time.created,
            projectId: active.projectID,
            directory: active.directory,
          })

          const archivedInfo = allRoots.find((item) => item.id === archived.id)!
          const activeInfo = allRoots.find((item) => item.id === active.id)!
          const archivedDisplayTitle = formatSessionDisplayTitle(archivedInfo, Session.forkLineage(archivedInfo.metadata))
          const activeDisplayTitle = formatSessionDisplayTitle(activeInfo, Session.forkLineage(activeInfo.metadata))
          expect(archivedDisplayTitle).toMatch(/BI-05 Archived Root \[(archived|已归档)\]/)
          expect(activeDisplayTitle).toBe("BI-05 Active Root")

          const table = formatSessionTable([
            { id: archivedInfo.id, title: archivedDisplayTitle, time: archivedInfo.time },
            { id: activeInfo.id, title: activeDisplayTitle, time: activeInfo.time },
          ])
          expect(table).toContain(archivedDisplayTitle)
          expect(table).toContain("BI-05 Active Root")
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([tmp.path])
    }
  })
})
