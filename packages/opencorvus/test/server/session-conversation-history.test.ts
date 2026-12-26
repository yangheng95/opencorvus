import { z } from "zod"
import { afterEach, describe, expect, test } from "bun:test"
import { Identifier } from "../../src/id/id"
import { ensureMissionSession } from "../../src/mission/session"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import fs from "node:fs/promises"
import path from "node:path"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { MessageStore } from "../../src/session/message-store"
import { MessageTable } from "../../src/session/session.sql"
import { Database } from "../../src/storage/db"
import { projectPersistedSessionMessage } from "../../src/orchestrator/protocol/message-bridge"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { conforms, documentFor } from "../fixture/openapi"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

describe("session conversation history", () => {
  test("the session history key alone resolves same-time inputs after reopening", async () => {
    await using project = await memoryDirectory()
    const stamp = Date.now()
    const ids = Array.from({ length: 104 }, (_, i) => `msg_history${String(i).padStart(3, "0")}`)
    ids.push("msg_\uE000", "msg_\u{10000}")
    const sessionID = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { id } = await Session.create({ kind: "assistant", title: "Restored messages" })
        // The last 57 inputs share a timestamp and cross the 50-row stream boundary.
        const rows = ids.map((messageID, index) => {
          const created = Math.min(stamp, stamp - 49 + index)
          const data = {
            role: "user" as const,
            author: "user" as const,
            agent: "chat",
            time: { created },
            model: { providerID: "historical", modelID: "historical" },
          }
          return { id: messageID, session_id: id, time_created: created, time_updated: created, data }
        })
        Database.immediateTransaction(db => {
          db.insert(MessageTable).values(rows).run()
        })
        for (const messageID of ids.slice(-2)) {
          await Session.updatePart({ id: Identifier.ascending("part"), sessionID: id, messageID, type: "text", text: messageID })
        }
        const stream = await Array.fromAsync(MessageStore.stream(id))
        expect(stream.map(row => row.info.id)).toEqual(ids.toReversed())
        return id
      },
    })
    await Instance.disposeAll()
    Database.close()
    const headers = { "x-opencorvus-directory": project.path }
    for (const limit of [1, 50, 51]) {
      const response = await Server.App().request(`/session/${sessionID}/message?limit=${limit}`, { headers })
      expect(response.status).toBe(200)
      const messages = await response.json()
      expect(messages.map((row: { info: { id: string } }) => row.info.id)).toEqual(ids.slice(-limit))
      expect(messages.at(-1).parts).toMatchObject([{ type: "text", text: ids.at(-1) }])
    }
    const url = `/session/${sessionID}/conversation`
    const tail = await Server.App().request(`${url}?tail_limit=1`, { headers })
    expect(tail.status).toBe(200)
    const { history } = await tail.json()
    const { transcript, view } = await (await Server.App().request(`${url}?tail_limit=2`, { headers })).json()
    expect(transcript.map((m: { info: { id: string } }) => m.info.id)).toEqual(ids.slice(-2))
    expect(view.messages.map((m: { messageID: string }) => m.messageID)).toEqual(ids.slice(-2))
    expect(history).toMatchObject({ oldestTimestamp: stamp, oldestMessageID: ids[105], hasMore: true })
    const page = (orderKey: string, fields: Record<string, string> = {}) => Server.App().request(
      `${url}/history?${new URLSearchParams({ before: String(stamp), before_order_key: orderKey, limit: "1", ...fields })}`,
      { headers },
    )
    const older = await page(history.oldestOrderKey)
    expect(older.status).toBe(200)
    const previous = await older.json()
    const next = await (await page(previous.history.oldestOrderKey, { before: String(previous.history.oldestTimestamp) })).json()
    expect([previous.history.oldestMessageID, next.history.oldestMessageID]).toEqual([ids[104], ids[103]])
    const conflicts: Record<string, string>[] = [
      { before_id: ids[100]! },
      { before: String(stamp - 1) },
      { before_order_key: "invalid" },
    ]
    for (const fields of conflicts) {
      const error = await page(history.oldestOrderKey, fields)
      expect(error.status).toBe(400)
      expect(await error.json()).toMatchObject({ success: false, error: [{ path: [Object.keys(fields)[0]] }] })
    }
  }, 120_000)

  test("child messages retain their parent and actor on cold tail and history pages", async () => {
    await using project = await memoryProject("child-history-parent")
    const saved = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "assistant", title: "Parent conversation" })
        const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Delegated conversation" })
        const inputs: Array<{ id: string; agent: string }> = []
        for (const [agent, text] of [["coding", "First child input"], ["work", "Second child input"]]) {
          const info = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: child.id,
            role: "user",
            author: "user",
            agent,
            time: { created: Date.now() },
            model: { providerID: "historical", modelID: "historical" },
          })
          const part = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: child.id,
            messageID: info.id,
            type: "text",
            text,
          })
          expect(projectPersistedSessionMessage({ info, parts: [part] }).info).toMatchObject({
            parentSessionID: root.id,
            agentID: agent,
            sessionAgentID: agent,
          })
          inputs.push({ id: info.id, agent })
        }
        return { rootID: root.id, childID: child.id, inputs }
      },
    })
    await Instance.disposeAll()
    const headers = { "x-opencorvus-directory": project.path }
    const url = `/session/${saved.rootID}/conversation`
    const tail = await Server.App().request(`${url}?tail_limit=1`, { headers })
    expect(tail.status).toBe(200)
    const { transcript, history } = await tail.json()
    const before = new URLSearchParams({
      before: String(history.oldestTimestamp),
      before_order_key: history.oldestOrderKey,
      before_id: history.oldestMessageID,
      limit: "1",
    })
    const previous = await Server.App().request(`${url}/history?${before}`, { headers })
    expect(previous.status).toBe(200)
    const page = await previous.json()
    expect([...page.transcript, ...transcript].map((entry) => entry.info)).toMatchObject(
      saved.inputs.map(({ id, agent }) => ({
        id,
        sessionID: saved.childID,
        parentSessionID: saved.rootID,
        agentID: agent,
        sessionAgentID: agent,
      })),
    )
    const full = await Server.App().request(url, { headers })
    expect(full.status).toBe(200)
    const { agentView } = await full.json()
    expect(agentView.sessions.filter((row: { sessionID: string }) => row.sessionID === saved.childID)).toMatchObject(
      saved.inputs.map(({ id, agent }) => ({
        sessionID: saved.childID,
        inputMessageID: id,
        agentID: agent,
        status: "unobserved",
      })),
    )
    const parentID = saved.inputs[1]!.id
    const { replyID, queuedID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const sessionID = saved.childID
        const replyID = Identifier.ascending("message")
        const queuedID = Identifier.ascending("message")
        const created = Date.now()
        const reply = await Session.updateMessage({
          id: replyID,
          sessionID,
          parentID,
          acceptedInputMessageIDs: saved.inputs.map((input) => input.id),
          role: "assistant", author: "memory", agent: "memory",
          providerID: "historical", modelID: "historical",
          time: { created },
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        if (reply.role !== "assistant") throw new Error("Expected the memory reply")
        const appendText = (messageID: string, text: string) =>
          Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text })
        await appendText(replyID, "Shared memory report")
        await Session.updateMessage({ ...reply, time: { created, completed: Date.now() }, finish: "stop" })
        await Session.updateMessage({
          id: queuedID,
          sessionID,
          role: "user",
          author: "user",
          agent: "chat",
          pendingDelivery: true,
          time: { created: Date.now() },
          model: { providerID: "historical", modelID: "historical" },
        })
        await appendText(queuedID, "Queued for chat")
        return { replyID, queuedID }
      },
    })
    for (const limit of [4, 2]) {
      const response = await Server.App().request(`${url}?tail_limit=${limit}`, { headers })
      expect(response.status).toBe(200)
      const { agentView } = await response.json()
      expect(agentView.sessions.filter((row: { sessionID: string }) => row.sessionID === saved.childID)).toMatchObject([
        { inputMessageID: parentID, agentID: "work", messageIDs: limit === 4 ? [saved.inputs[0]!.id, parentID, replyID] : [replyID] },
        { inputMessageID: queuedID, agentID: "chat", status: "pending", messageIDs: [queuedID] },
      ])
      expect(agentView.messages.find((row: { messageID: string }) => row.messageID === replyID)).toMatchObject({
        inputMessageID: parentID, agentID: "memory", sessionAgentID: "work",
      })
    }
  }, 60_000)

  test.each(["assistant", "mission"] as const)(
    "cold %s history advances a bounded real control-only identity window",
    async (kind) => {
      await using project = await memoryProject(`control-only-history-${kind}`)
      const saved = await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session =
            kind === "mission"
              ? await ensureMissionSession({
                  missionID: "control-only-history",
                  defaultCwd: project.path,
                  productPillar: "code",
                  heldExpertSquadIDs: ["base"],
                })
              : await Session.create({ kind, title: "Control-only history" })
          const agent = kind === "mission" ? "mission" : "assistant"
          const inputID = Identifier.ascending("message")
          const started = Date.now() - 5000
          await Session.updateMessage({
            id: inputID,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent,
            time: { created: started },
            model: { providerID: "historical", modelID: "historical" },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: inputID,
            type: "text",
            text: "Read this bounded history",
          })
          const messageIDs: string[] = []
          const partIDs: string[] = []
          for (let index = 0; index < 2; index++) {
            const messageID = Identifier.ascending("message")
            await Session.updateMessage({
              id: messageID,
              parentID: inputID,
              sessionID: session.id,
              role: "assistant",
              author: agent,
              agent,
              providerID: "historical",
              modelID: "historical",
              time: { created: started + index + 1 },
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            })
            const partID = Identifier.ascending("part")
            await Session.updatePart({ id: partID, sessionID: session.id, messageID, type: "step-start" })
            messageIDs.push(messageID)
            partIDs.push(partID)
          }
          return { sessionID: session.id, inputID, messageIDs, partIDs }
        },
      })
      await Instance.disposeAll()
      Server.resetProjectRoutesAppForTest()
      const headers = { "x-opencorvus-directory": project.path }
      const tailResponse = await runOutsideInstanceContext(() =>
        Server.App().request(`/session/${saved.sessionID}/conversation?tail_limit=1`, { headers }),
      )
      expect(tailResponse.status).toBe(200)
      const tail = await tailResponse.json()
      expect(tail.transcript).toMatchObject([
        {
          info: { id: saved.messageIDs[1], sessionID: saved.sessionID },
          parts: [{ id: saved.partIDs[1], type: "step-start" }],
        },
      ])
      expect(tail.history).toMatchObject({ oldestMessageID: saved.messageIDs[1], hasMore: true, limit: 1 })
      expect(
        tail.view.sessions.find((session: { sessionID: string }) => session.sessionID === saved.sessionID).messageIDs,
      ).toEqual([saved.messageIDs[1]])
      const pageQuery = new URLSearchParams({
        before: String(tail.history.oldestTimestamp),
        before_order_key: tail.history.oldestOrderKey,
        before_id: tail.history.oldestMessageID,
        limit: "1",
      })
      const pageResponse = await runOutsideInstanceContext(() =>
        Server.App().request(`/session/${saved.sessionID}/conversation/history?${pageQuery}`, { headers }),
      )
      expect(pageResponse.status).toBe(200)
      const page = await pageResponse.json()
      expect(page.transcript).toMatchObject([
        { info: { id: saved.messageIDs[0] }, parts: [{ id: saved.partIDs[0], type: "step-start" }] },
      ])
      expect(page.history).toMatchObject({ oldestMessageID: saved.messageIDs[0], hasMore: true, limit: 1 })
      const inputQuery = new URLSearchParams({
        before: String(page.history.oldestTimestamp),
        before_order_key: page.history.oldestOrderKey,
        before_id: page.history.oldestMessageID,
        limit: "1",
      })
      const inputResponse = await runOutsideInstanceContext(() =>
        Server.App().request(`/session/${saved.sessionID}/conversation/history?${inputQuery}`, { headers }),
      )
      expect(inputResponse.status).toBe(200)
      const input = await inputResponse.json()
      expect(input.transcript).toMatchObject([
        { info: { id: saved.inputID }, parts: [{ type: "text", text: "Read this bounded history" }] },
      ])
      expect(input.view.messages.map((message: { messageID: string }) => message.messageID)).toEqual([saved.inputID])
      expect(input.history).toMatchObject({ oldestMessageID: saved.inputID, hasMore: false, limit: 1 })
    },
    30_000,
  )

  test("a cold capability assignment error is actionable while history remains readable", async () => {
    await using project = await memoryProject("history-invalid-capability")
    const { root, child, messageID } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const root = await Session.create({ kind: "assistant", title: "Config owner" })
        const child = await Session.create({ kind: "assistant", parentID: root.id, title: "Inherited config" })
        const messageID = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: messageID, sessionID: root.id, role: "user", author: "user", agent: "chat",
            time: { created: Date.now() }, model: { providerID: "historical", modelID: "historical" },
          },
          parts: [{ id: Identifier.ascending("part"), messageID, sessionID: root.id, type: "text", text: "Earlier input" }],
        })
        return { root, child, messageID }
      },
    })
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    const file = path.join(project.path, ".opencorvus", "opencorvus.jsonc")
    await fs.mkdir(path.dirname(file), { recursive: true })
    const reopen = async (config: object) => {
      await Instance.disposeAll()
      Server.resetProjectRoutesAppForTest()
      await fs.writeFile(file, JSON.stringify(config))
    }
    const configRequest = (sessionID: string, method: string) => runOutsideInstanceContext(() =>
      Server.App().request(`/session/${sessionID}/config`, {
        headers, method, body: method === "PATCH" ? "{}" : undefined,
      }),
    )
    await reopen({
      primary_assistant_capabilities: {
        chat: { mcp_servers: { policy: "explicit", enabled: ["missing-history-service"] } },
      },
    })
    const history = await Server.App().request(`/session/${root.id}/conversation`, { headers })
    expect(history.status).toBe(200)
    expect((await history.json()).transcript).toMatchObject([
      { info: { id: messageID }, parts: [{ text: "Earlier input" }] },
    ])
    const document = await documentFor(project.path)
    const operations = { GET: "session.config.get", PATCH: "session.config.update" }
    for (const [method, id] of Object.entries(operations)) {
      const response = await configRequest(root.id, method)
      const actual = { status: response.status, body: await response.json() }
      conforms(document, id, actual)
      expect(actual).toMatchObject({
        status: 400,
        body: {
          name: "ConversationCapabilityInvalidAssignmentError",
          data: { message: "chat mcp_servers references an unknown MCP server: missing-history-service" },
        },
      })
      expect(response.headers.get("x-opencorvus-request-id")).toEqual(expect.any(String))
    }
    await reopen({})
    expect((await configRequest(root.id, "GET")).status).toBe(200)
    for (const [method, id] of Object.entries(operations)) {
      const response = await configRequest(child.id, method)
      const actual = { status: response.status, body: await response.json() }
      conforms(document, id, actual)
      expect(actual).toMatchObject({
        status: 400,
        body: { name: "ChildSessionConfigError", data: { sessionID: child.id, parentID: root.id } },
      })
    }
  }, 120_000)

  test("cold persisted tail and preceding page retain real messages while current execution config has a missing model", async () => {
    await using project = await memoryProject("cold-history-missing-model")
    const saved = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Cold persisted history" })
        const messageIDs: string[] = []
        for (let index = 0; index < 4; index++) {
          const message = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "user",
            time: { created: Date.now() - 5000 + index },
            model: { providerID: "historical-provider", modelID: "historical-model" },
          })
          messageIDs.push(message.id)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: message.id,
            type: "text",
            text: `Cold historical body ${index}`,
          })
        }
        return { sessionID: session.id, messageIDs }
      },
    })
    await fs.mkdir(path.join(project.path, ".opencorvus"), { recursive: true })
    await fs.writeFile(
      path.join(project.path, ".opencorvus", "opencorvus.jsonc"),
      JSON.stringify({ model: "missing-history-provider/missing-history-model" }),
    )
    await Instance.disposeAll()
    Server.resetProjectRoutesAppForTest()
    const headers = { "x-opencorvus-directory": project.path }
    const config = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.sessionID}/config`, { headers }),
    )
    const actual = { status: config.status, body: await config.json() }
    conforms(await documentFor(project.path), "session.config.get", actual)
    expect(actual).toMatchObject({
      status: 400,
      body: {
        name: "ProviderModelNotFoundError",
        data: { providerID: "missing-history-provider", modelID: "missing-history-model" },
      },
    })
    await Instance.disposeAll()
    const tailResponse = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.sessionID}/conversation?tail_limit=2`, { headers }),
    )
    expect(tailResponse.status).toBe(200)
    const tail = (await tailResponse.json()) as {
      transcript: Array<{ info: { id: string }; parts: Array<{ type: string; text?: string }> }>
      history: { oldestTimestamp: number; oldestOrderKey: string; oldestMessageID: string; hasMore: boolean }
    }
    expect(
      tail.transcript.map((message) => ({
        id: message.info.id,
        text: message.parts.filter((part) => part.type === "text").map((part) => part.text),
      })),
    ).toEqual(saved.messageIDs.slice(-2).map((id, index) => ({ id, text: [`Cold historical body ${index + 2}`] })))
    expect(tail.history).toMatchObject({ oldestMessageID: saved.messageIDs[2], hasMore: true })
    await Instance.disposeAll()
    const params = new URLSearchParams({
      before: String(tail.history.oldestTimestamp),
      before_order_key: tail.history.oldestOrderKey,
      before_id: tail.history.oldestMessageID,
      limit: "2",
    })
    const pageResponse = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.sessionID}/conversation/history?${params}`, { headers }),
    )
    const page = (await pageResponse.json()) as { transcript?: typeof tail.transcript; history?: { hasMore: boolean } }
    expect({ status: pageResponse.status, body: page }).toMatchObject({
      status: 200,
      body: { history: { hasMore: false } },
    })
    expect(
      page.transcript!.map((message) => ({
        id: message.info.id,
        text: message.parts.filter((part) => part.type === "text").map((part) => part.text),
      })),
    ).toEqual(saved.messageIDs.slice(0, 2).map((id, index) => ({ id, text: [`Cold historical body ${index}`] })))
  }, 30_000)

  test("cold historical reads reject another real Project's Session with the typed404 contract", async () => {
    await using owner = await memoryProject("history-owner-project")
    await using foreign = await memoryProject("history-foreign-project")
    const sessionID = await Instance.provide({
      directory: owner.path,
      fn: async () => (await Session.create({ kind: "assistant", title: "Owner-only historical Session" })).id,
    })
    await Instance.disposeAll()
    const response = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${sessionID}/conversation?tail_limit=2`, {
        headers: { "x-opencorvus-directory": foreign.path },
      }),
    )
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 404,
      body: { name: "NotFoundError", data: { message: `Session not found: ${sessionID}` } },
    })
  }, 30_000)

  test("hydrates a bounded persisted tail and pages the preceding messages", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Bounded Mission transcript" })
        const messageIDs: string[] = []
        const started = Date.now() - 10_000
        for (let index = 0; index < 12; index += 1) {
          const message = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            time: { created: started + index },
            agent: "user",
            model: { providerID: "test", modelID: "test" },
          })
          messageIDs.push(message.id)
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: message.id,
            type: "text",
            text: `Persisted message ${index}`,
          })
        }

        const headers = { "x-opencorvus-directory": project.path }
        const hydrateResponse = await Server.App().request(`/session/${session.id}/conversation?tail_limit=3`, {
          headers,
        })
        expect(hydrateResponse.status).toBe(200)
        const Page = z.object({
          transcript: z.array(z.object({ info: z.object({ id: z.string() }) })),
          history: z.looseObject({ oldestTimestamp: z.number(), oldestOrderKey: z.string(), oldestMessageID: z.string() }),
        })
        const hydrate = Page.parse(await hydrateResponse.json())
        expect({
          ids: hydrate.transcript.map((message) => message.info.id),
          history: hydrate.history,
        }).toEqual({
          ids: messageIDs.slice(-3),
          history: expect.objectContaining({
            oldestMessageID: messageIDs.at(-3),
            hasMore: true,
            limit: 3,
          }),
        })

        const historyResponse = await Server.App().request(
          `/session/${session.id}/conversation/history?before=${hydrate.history.oldestTimestamp}` +
            `&before_order_key=${encodeURIComponent(hydrate.history.oldestOrderKey)}` +
            `&before_id=${encodeURIComponent(hydrate.history.oldestMessageID)}` +
            `&limit=4`,
          { headers },
        )
        expect(historyResponse.status).toBe(200)
        const history = Page.parse(await historyResponse.json())
        expect({
          ids: history.transcript.map((message) => message.info.id),
          history: history.history,
        }).toEqual({
          ids: messageIDs.slice(5, 9),
          history: expect.objectContaining({
            oldestMessageID: messageIDs[5],
            hasMore: true,
            limit: 4,
          }),
        })
      },
    })
  }, 30_000)
})
