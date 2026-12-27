import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { generateSpecs } from "hono-openapi"
import { ConfigRoutes } from "../src/server/routes/config"
import { RightSidebarConversationRoutes } from "../src/server/routes/right-sidebar-conversation"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { GlobalCreationAllocation } from "../src/project/global-creation-allocation"
import { GlobalConversationService } from "../src/chat/global-chat-service"
import { formatSettledAssistantExcerpt, listMailbox } from "../src/engine/mailbox"
import { EngineProtocol } from "../src/engine/protocol"
import { Event } from "../src/engine/model"
import { Database } from "../src/storage/db"
import type { Message } from "../src/session/message"
import { MessageTable, PartTable } from "../src/session/session.sql"
import { Session } from "../src/session"
import { Identifier } from "../src/id/id"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { createTask } from "./fixture/conversation-artifact"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Slices W-X backend contracts (W-01, W-02, W-03, X-04)", () => {
  test("W-01: sidebar Chat and Work session search matches literal %, _ and accented Unicode identically to Session.list", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-w01-search-"))
    try {
      await memoryProject(dir)
      const titles = ["Budget 100%", "Budget 1000", "Budget 100_due", "Budget 100Xdue", "Budget État"]
      const routes = {
        chat: RightSidebarConversationRoutes("chat"),
        work: RightSidebarConversationRoutes("work"),
      }

      await Instance.provide({
        directory: dir,
        fn: async () => {
          for (const experience of ["chat", "work"] as const) {
            for (const title of titles) {
              const createRes = await routes[experience].request("/session", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
              })
              expect(createRes.status).toBe(201)
              const created = (await createRes.json()) as { session: { id: string } }
              const patchRes = await routes[experience].request(`/session/${created.session.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title }),
              })
              expect(patchRes.status).toBe(200)
            }
          }

          const querySidebar = async (experience: "chat" | "work", query: string, limit = 10) => {
            const res = await routes[experience].request(`/sessions?search=${encodeURIComponent(query)}&limit=${limit}`)
            expect(res.status).toBe(200)
            return (await res.json()) as { sessions: { title: string }[]; nextCursor?: unknown }
          }

          const queryCanonical = (query: string) => [...Session.list({ search: query, limit: 10 })].map((s) => s.title)

          expect((await querySidebar("chat", "Budget 100%")).sessions.map((s) => s.title)).toEqual(["Budget 100%"])
          expect((await querySidebar("work", "Budget 100%")).sessions.map((s) => s.title)).toEqual(["Budget 100%"])
          expect(queryCanonical("Budget 100%")).toEqual(["Budget 100%", "Budget 100%"])

          expect((await querySidebar("chat", "Budget 100_due")).sessions.map((s) => s.title)).toEqual(["Budget 100_due"])
          expect((await querySidebar("work", "Budget 100_due")).sessions.map((s) => s.title)).toEqual(["Budget 100_due"])

          expect((await querySidebar("chat", "Budget état")).sessions.map((s) => s.title)).toEqual(["Budget État"])
          expect((await querySidebar("work", "Budget état")).sessions.map((s) => s.title)).toEqual(["Budget État"])
          expect(queryCanonical("Budget état")).toEqual(["Budget État", "Budget État"])

          const pageOne = await querySidebar("chat", "Budget 100%", 1)
          expect(pageOne.sessions.map((s) => s.title)).toEqual(["Budget 100%"])
          expect(pageOne.nextCursor).toBeUndefined()
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("W-02: POST /config/proxy/test publishes BadRequestError alongside NetworkProxyTestResponse on HTTP 400", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-w02-proxy-"))
    try {
      await memoryProject(dir)
      const routes = ConfigRoutes()
      const spec = (await generateSpecs(routes)) as {
        paths?: Record<
          string,
          {
            post?: {
              responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>
            }
          }
        >
      }
      const response400 = spec.paths?.["/proxy/test"]?.post?.responses?.["400"]?.content?.["application/json"]?.schema
      const branches = JSON.stringify(response400 ?? {})
      expect(branches).toContain("#/components/schemas/BadRequestError")
      expect(branches).toContain("#/components/schemas/NetworkProxyTestResponse")

      await Instance.provide({
        directory: dir,
        fn: async () => {
          const missingRes = await routes.request("/proxy/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ proxy: {} }),
          })
          expect(missingRes.status).toBe(400)
          expect(await missingRes.json()).toMatchObject({ ok: false, status: "error" })

          const invalidRes = await routes.request("/proxy/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ proxy: { url: "invalid url" } }),
          })
          expect(invalidRes.status).toBe(400)
          expect(await invalidRes.json()).toMatchObject({
            success: false,
            data: { message: "Request validation failed" },
          })
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("W-03: mailbox task.settled resolves bounded visible assistant outcome for display and search", async () => {
    expect(
      formatSettledAssistantExcerpt([
        { type: "text", text: "ignored note", ignored: true },
        { type: "text", text: "synthetic note", synthetic: true },
        { type: "text", text: "  W-alpha-63  \n\n confirmed  " },
      ]),
    ).toBe("W-alpha-63 confirmed")
    expect(formatSettledAssistantExcerpt([{ type: "text", text: "x".repeat(300) }])?.length).toBe(240)

    const dir = await mkdtemp(path.join(os.tmpdir(), "oc-w03-mailbox-"))
    try {
      await memoryProject(dir)
      const created = await createTask(dir, "W read-only fact check")
      const msg1 = Identifier.ascending("message")
      const msg2 = Identifier.ascending("message")
      const now = Date.now()
      Database.immediateTransaction((db) => {
        for (const [messageID, answer] of [
          [msg1, "W-alpha-63"],
          [msg2, "Acknowledged: the value is W-alpha-63."],
        ] as const) {
          const data: Omit<Message.Assistant, "id" | "sessionID"> = {
            role: "assistant",
            author: "agent",
            parentID: Identifier.ascending("message"),
            modelID: "deepseek-flash",
            providerID: "deepseek",
            agent: "chat",
            path: { cwd: dir, root: dir },
            cost: 0,
            tokens: { total: 2, input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now },
          }
          db.insert(MessageTable)
            .values({
              id: messageID,
              session_id: created.scope.sessionID,
              time_created: now,
              time_updated: now,
              data,
            })
            .run()
          db.insert(PartTable)
            .values({
              id: Identifier.ascending("part"),
              message_id: messageID,
              time_created: now,
              time_updated: now,
              data: { type: "text", text: answer },
            })
            .run()
        }
        EngineProtocol.emitInTransaction(
          Event.TaskSettled,
          {
            taskID: created.taskID,
            ingressID: "art_ingress_one",
            dispositionID: "art_dsp_one",
            assistantMessageID: msg1,
            summary: `Task ${created.taskID} settled ingress art_ingress_one`,
          },
          { source: "task-control", emittedAt: now + 1 },
        )
        EngineProtocol.emitInTransaction(
          Event.TaskSettled,
          {
            taskID: created.taskID,
            ingressID: "art_ingress_two",
            dispositionID: "art_dsp_two",
            assistantMessageID: msg2,
            summary: `Task ${created.taskID} settled ingress art_ingress_two`,
          },
          { source: "task-control", emittedAt: now + 2 },
        )
        EngineProtocol.emitInTransaction(
          Event.TaskSettled,
          {
            taskID: created.taskID,
            ingressID: "art_ingress_silent",
            dispositionID: "art_dsp_silent",
            summary: `Task ${created.taskID} settled ingress art_ingress_silent`,
          },
          { source: "task-control", emittedAt: now + 3 },
        )
      })

      const page = listMailbox({ view: "active", limit: 10 })
      expect(page.items.map((item) => item.body)).toEqual([
        "Task settled without visible text output.",
        "Acknowledged: the value is W-alpha-63.",
        "W-alpha-63",
      ])
      const matched = listMailbox({ view: "active", search: "W-alpha-63", limit: 10 })
      expect(matched.items.map((item) => item.body)).toEqual([
        "Acknowledged: the value is W-alpha-63.",
        "W-alpha-63",
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("X-04: GlobalConversationService.create persists automation title while preserving subsequent user renames", async () => {
    const requestID = "req-x04-global-title"
    const allocation = GlobalCreationAllocation.reserve({
      kind: "automation_run",
      requestID,
      requestContract: { protocol: "automation-run-project-v1", requestID },
      resolutionSeed: {},
    })
    const sessionID = Identifier.ascending("session")
    const created = await runOutsideInstanceContext(() =>
      GlobalConversationService.create({
        experience: "chat",
        sessionID,
        title: "Astra Juniper",
        creationAllocation: allocation,
        initialConfigOverlay: {},
      }),
    )
    expect(created.session.title).toBe("Astra Juniper")

    const renamed = await Instance.provide({
      directory: created.session.directory,
      fn: () => Session.setTitle({ sessionID: created.session.id, title: "User Custom Name" }),
    })
    expect(renamed.title).toBe("User Custom Name")
    const reloaded = await Session.get(created.session.id)
    expect(reloaded.title).toBe("User Custom Name")
  })
})
