import { Config } from "@/config/config"
import { z } from "zod"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import fs from "node:fs/promises"
import path from "node:path"
import { ConfigPaths } from "../../src/config/paths"
import { Session } from "../../src/session"
import type { Message } from "../../src/session/message"
import { SessionStatus } from "../../src/session/status"
import { Identifier } from "../../src/id/id"
import { Server } from "../../src/server/server"
import { SideChatIdentity, sideChatInstructions } from "../../src/chat/side-chat-identity"
import { EffectiveConfig } from "../../src/config/effective"
import { ensureMissionSession } from "../../src/mission/session"
import { EngineTaskTable } from "../../src/engine/engine.sql"
import { acceptTaskRootIngressInTransaction, acquireTaskRootIngressLease } from "../../src/engine/task-root-fact-store"
import { requireTask } from "../../src/engine/store"
import { taskOrchestratorSession } from "../../src/orchestrator/task-session"
import { SessionPromptState } from "../../src/session/prompt/state"
import { currentRuntimeOccurrenceID } from "../../src/runtime/process-occurrence"
import { prepareTaskRootMessageDelivery } from "../../src/task-api/task-root-message"
import { LLM } from "../../src/session/llm"
import { Provider } from "../../src/provider/provider"
import { controlledProviderDefinition } from "../fixture/controlled-streaming-provider"
import { Database } from "../../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { conforms, operation, request } from "../fixture/openapi"
import { persistNaturalTaskReply } from "../fixture/task-root-reply"

const Conversation = z.object({
  transcript: z.array(z.object({
    info: z.object({ id: z.string(), author: z.string(), agent: z.string() }),
    parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  })),
})

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function input(sessionID: string, text: string, actor = "chat") {
  const id = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id,
      sessionID,
      role: "user",
      author: "user",
      agent: actor,
      model: { providerID: "test", modelID: "side-chat" },
      time: { created: Date.now() },
    },
    parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text }],
  })
  return id
}

async function reply(sessionID: string, parentID: string, text: string, completed = true, actor = "chat") {
  const id = Identifier.ascending("message")
  await Session.persistMessage({
    info: {
      id,
      sessionID,
      role: "assistant",
      author: actor,
      agent: actor,
      parentID,
      acceptedInputMessageIDs: [parentID],
      providerID: "test",
      modelID: "side-chat",
      cost: 0,
      path: { cwd: Instance.directory, root: Instance.worktree },
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      ...(completed ? { finish: "stop" } : {}),
      time: { created: Date.now(), ...(completed ? { completed: Date.now() } : {}) },
    },
    parts: [{ id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text }],
  })
  return id
}

describe("source-scoped side conversations", () => {
  test("an archive at time zero agrees across conversation state and both side chat routes", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id } = await Session.create({ kind: "assistant", title: "Review" })
      const base = "/session/" + id
      const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
      const archive = (archived: number | null) => Server.App().request(base, {
        method: "PATCH", headers, body: JSON.stringify({ time: { archived } }),
      })
      const side = () => Server.App().request(base + "/side-chat", { method: "POST", headers })
      expect(await (await archive(0)).json()).toMatchObject({ id, time: { archived: 0 } })
      const conversation = await Server.App().request(base + "/conversation", { headers })
      const responses = [await side(), await Server.App().request(base + "/fork", {
        method: "POST", headers, body: JSON.stringify({ purpose: "side-chat" }),
      })]
      expect({
        status: (await conversation.json()).board.status,
        copies: await Promise.all(responses.map(async response => {
          const body = await response.json()
          return [response.status, body.name, body.data?.reason]
        })),
      }).toEqual({
        status: "archived",
        copies: [[400, "SideChatSourceError", "archived"], [400, "SideChatSourceError", "archived"]],
      })
      expect((await archive(null)).status).toBe(200)
      expect(await (await side()).json()).toMatchObject({ metadata: { sideChat: { sourceSessionID: id } } })
    } })
  }, 120_000)

  test("an archive committed during copy preparation owns side chat admission", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Review" })
      await reply(sessionID, await input(sessionID, "Review the file."), "Complete.")
      const pending = Session.fork({ sessionID, purpose: "side-chat" })
      const archived = await Session.setArchived({ sessionID, time: Date.now() })
      expect(archived.time.archived).toBeGreaterThan(0)
      await expect(pending).rejects.toMatchObject({ name: "SideChatSourceError", data: { sessionID, reason: "archived" } })
    } })
  }, 90_000)

  test("F-36: project status reports idle, retry, streaming and terminal execution observations", async () => {
    await using project = await memoryProject("side-status-variants")
    const statuses: SessionStatus.Info[] = [
      { type: "idle" },
      { type: "retry", attempt: 2, message: "Retrying the request", next: Date.now() + 30_000 },
      { type: "streaming" },
      { type: "terminal", reason: "completed" },
      { type: "terminal", reason: "coordinated" },
      { type: "terminal", reason: "error", error: "Request failed" },
      { type: "terminal", reason: "aborted" },
    ]
    const expected: Record<string, SessionStatus.Info> = {}
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        for (const status of statuses) {
          const { id } = await Session.create({ kind: "assistant", title: `Status ${status.type}` })
          const inputMessageID = await input(id, "Check this session's status")
          expected[id] = status
          SessionStatus.beginExecutionOccurrence(id, inputMessageID)
          await SessionStatus.set(id, status, { inputMessageID })
        }
      } })
      const actual = await request(project.path, "GET", "/session/status")
      expect(actual).toEqual({ status: 200, body: expected })
      const spec = await Server.openapi()
      conforms(spec, "session.status", actual)
      const description = operation(spec, "session.status").value.description
      for (const type of new Set(statuses.map((status) => status.type))) expect(description).toContain(type)
      expect(description).toContain("settlement reason")
    } finally {
      for (const id of Object.keys(expected)) SessionStatus.release(id)
    }
  })

  test("cold status reads retain each Project's exact terminal map with an unavailable model", async () => {
    await using first = await memoryProject("side-status-first")
    await using second = await memoryProject("side-status-second")
    const saved: { directory: string; sessionID: string; status: SessionStatus.Info }[] = []
    try {
      for (const [project, reason] of [[first, "completed"], [second, "aborted"]] as const) {
        const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
          const session = await Session.create({ kind: "assistant", title: `Status ${reason}` })
          const messageID = await input(session.id, "Accepted status input")
          SessionStatus.beginExecutionOccurrence(session.id, messageID)
          await SessionStatus.set(session.id, { type: "terminal", reason }, { inputMessageID: messageID })
          return session.id
        } })
        saved.push({ directory: project.path, sessionID, status: { type: "terminal", reason } })
        const configFile = ConfigPaths.projectFile(project.path)
        await fs.mkdir(path.dirname(configFile), { recursive: true })
        await fs.writeFile(configFile, JSON.stringify({ model: "missing-status-provider/missing-status-model" }))
      }
      await Instance.disposeAll()
      Server.resetProjectRoutesAppForTest()
      for (const record of saved) {
        const response = await runOutsideInstanceContext(() => Server.App().request("/session/status", { headers: { "x-opencorvus-directory": record.directory } }))
        expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: { [record.sessionID]: record.status } })
      }
    } finally {
      for (const record of saved) SessionStatus.release(record.sessionID)
    }
  })
  test("side history returns original Work authors and later Chat messages through the real route", async () => {
    await using project = await memoryProject("side-history-message-owner")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Work reference source" })
        const sourceInput = await input(source.id, "Original Work question", "work")
        await reply(source.id, sourceInput, "Original Work answer", true, "work")
        const side = await Session.fork({ sessionID: source.id, purpose: "side-chat" })
        const sideInput = await input(side.id, "Independent Chat question")
        await reply(side.id, sideInput, "Independent Chat answer")
        const response = await Server.App().request(`/session/${side.id}/conversation`, { headers: { "x-opencorvus-directory": project.path } })
        expect(response.status).toBe(200)
        const body = Conversation.parse(await response.json())
        expect(body.transcript.map((message) => ({ author: message.info.author, agent: message.info.agent, text: message.parts.find((part) => part.type === "text")?.text }))).toEqual([
          { author: "user", agent: "work", text: "Original Work question" },
          { author: "work", agent: "work", text: "Original Work answer" },
          { author: "user", agent: "chat", text: "Independent Chat question" },
          { author: "chat", agent: "chat", text: "Independent Chat answer" },
        ])
      },
    })
  })
  test("cold history copies retain their source and configuration with a missing current model and exact Project authority", async () => {
    await using project = await memoryProject("cold-side-history")
    await using other = await memoryProject("cold-side-history-other")
    const saved = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Persisted main conversation" })
        await Session.mergeMetadata({
          sessionID: source.id,
          patch: {
            configOverlay: { model: "missing-side-provider/missing-side-model" },
          },
        })
        const request = await input(source.id, "Original complete source question")
        const response = await reply(source.id, request, "Original complete source answer")
        const first = await Session.fork({ sessionID: source.id, purpose: "side-chat" })
        const second = await Session.fork({ sessionID: source.id, purpose: "side-chat" })
        const emptySource = await Session.create({ kind: "assistant", title: "Empty side list source" })
        return { source, first, second, emptySource, sourceMessageIDs: [request, response] }
      },
    })
    const configPath = ConfigPaths.projectFile(project.path)
    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, JSON.stringify({ model: "missing-side-provider/missing-side-model" }))
    await Instance.disposeAll()
    Server.resetProjectRoutesAppForTest()
    const headers = { "x-opencorvus-directory": project.path }
    const config = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/config`, { headers }),
    )
    expect({ status: config.status, body: await config.json() }).toMatchObject({
      status: 400,
      body: {
        name: "ProviderModelNotFoundError",
        data: { providerID: "missing-side-provider", modelID: "missing-side-model" },
      },
    })
    await Instance.disposeAll()
    const list = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/side-chat`, { headers }),
    )
    expect(list.status).toBe(200)
    const sides = (await list.json()) as Session.Info[]
    expect(
      sides
        .map((side) => ({
          id: side.id,
          projectID: side.projectID,
          kind: side.kind,
          source: SideChatIdentity.parse(side.metadata?.sideChat).sourceSessionID,
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    ).toEqual(
      [saved.first, saved.second]
        .map((side) => ({ id: side.id, projectID: saved.source.projectID, kind: "assistant" as const, source: saved.source.id }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    )
    const actualCreationTimes = sides.map((side) => side.time.created)
    expect(actualCreationTimes).toEqual([...actualCreationTimes].sort((left, right) => right - left))
    const conversation = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.second.id}/conversation`, { headers }),
    )
    expect(conversation.status).toBe(200)
    const body = (await conversation.json()) as { transcript: Array<{ parts: Array<{ type: string; text?: string }> }> }
    expect(
      body.transcript.map((message) => message.parts.filter((part) => part.type === "text").map((part) => part.text)),
    ).toEqual([["Original complete source question"], ["Original complete source answer"]])
    await Instance.disposeAll()
    const empty = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.emptySource.id}/side-chat`, { headers }),
    )
    expect({ status: empty.status, body: await empty.json() }).toEqual({ status: 200, body: [] })
    await Instance.disposeAll()
    const foreign = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/side-chat`, {
        headers: { "x-opencorvus-directory": other.path },
      }),
    )
    expect({ status: foreign.status, body: await foreign.json() }).toMatchObject({
      status: 404,
      body: { name: "NotFoundError", data: { message: `Session not found: ${saved.source.id}` } },
    })
    await Instance.disposeAll()
    const create = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/side-chat`, { method: "POST", headers }),
    )
    const created = (await create.json()) as Session.Info
    expect({ status: create.status, body: created }).toMatchObject({
      status: 200,
      body: {
        projectID: saved.source.projectID,
        kind: "assistant",
        metadata: {
          configOverlay: { model: "missing-side-provider/missing-side-model" },
          sideChat: { sourceSessionID: saved.source.id },
        },
      },
    })
    await Instance.disposeAll()
    const fork = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/fork`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: "{}",
      }),
    )
    const forked = (await fork.json()) as Session.Info
    expect({
      status: fork.status,
      projectID: forked.projectID,
      parentID: forked.parentID,
      forkSourceSessionID: Session.forkLineage(forked.metadata)?.sourceSessionID,
    }).toEqual({
      status: 200,
      projectID: saved.source.projectID,
      parentID: undefined,
      forkSourceSessionID: saved.source.id,
    })
    for (const target of [created, forked]) {
      await Instance.disposeAll()
      const copy = await runOutsideInstanceContext(() =>
        Server.App().request(`/session/${target.id}/conversation`, { headers }),
      )
      const body = (await copy.json()) as { transcript: Message.VisibleWithParts[] }
      expect({ targetKind: target.kind, status: copy.status, body }).toMatchObject({ status: 200 })
      expect({
        status: copy.status,
        text: body.transcript.map((message) =>
          message.parts.filter((part) => part.type === "text").map((part) => part.text),
        ),
      }).toEqual({
        status: 200,
        text: [["Original complete source question"], ["Original complete source answer"]],
      })
      expect(new Set([...saved.sourceMessageIDs, ...body.transcript.map((message) => message.info.id)]).size).toBe(4)
    }
    const sourceAfter = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/message`, { headers }),
    )
    expect((await sourceAfter.json()).map((message: Message.VisibleWithParts) => message.info.id)).toEqual(
      saved.sourceMessageIDs,
    )
    for (const operation of ["side-chat", "fork"]) {
      await Instance.disposeAll()
      const foreignCopy = await runOutsideInstanceContext(() =>
        Server.App().request(`/session/${saved.source.id}/${operation}`, {
          method: "POST",
          headers: { "x-opencorvus-directory": other.path, "content-type": "application/json" },
          body: "{}",
        }),
      )
      expect({ status: foreignCopy.status, body: await foreignCopy.json() }).toMatchObject({
        status: 404,
        body: { name: "NotFoundError", data: { message: `Session not found: ${saved.source.id}` } },
      })
    }
    await Instance.disposeAll()
    const nested = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${created.id}/side-chat`, { method: "POST", headers }),
    )
    expect({ status: nested.status, body: await nested.json() }).toMatchObject({
      status: 400,
      body: { name: "SideChatSourceError", data: { sessionID: created.id, reason: "nested" } },
    })
    await Instance.provideProjectIdentity({
      directory: project.path,
      fn: () => Session.setArchived({ sessionID: saved.source.id, time: Date.now() }),
    })
    await Instance.disposeAll()
    const archived = await runOutsideInstanceContext(() =>
      Server.App().request(`/session/${saved.source.id}/side-chat`, { method: "POST", headers }),
    )
    expect({ status: archived.status, body: await archived.json() }).toMatchObject({
      status: 400,
      body: { name: "SideChatSourceError", data: { sessionID: saved.source.id, reason: "archived" } },
    })
  }, 60_000)

  for (const kind of ["assistant", "root", "mission"] as const) {
    test(`${kind} source creates an independent root from complete history through the real routes`, async () => {
      await using project = await memoryProject()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const source =
            kind === "mission"
              ? await ensureMissionSession({
                  missionID: "side-chat-source",
                  defaultCwd: project.path,
                  productPillar: "code",
                  heldExpertSquadIDs: ["base"],
                })
              : await Session.create({ kind, title: "Main work" })
          await Session.mergeMetadata({ sessionID: source.id, patch: { configOverlay: { model: "test/side-chat" } } })
          const first = await input(source.id, "Explain the design")
          await reply(source.id, first, "The design uses independent sessions.")
          const pending = await input(source.id, "Continue the main task")
          await reply(source.id, pending, "Still working", false)
          const headers = { "x-opencorvus-directory": project.path }
          const response = await Server.App().request(`/session/${source.id}/side-chat`, { method: "POST", headers })
          expect(response.status).toBe(200)
          const side = (await response.json()) as Session.Info
          const identity = SideChatIdentity.parse(side.metadata?.sideChat)
          const history = await Session.messages({ sessionID: side.id })
          expect({
            kind: side.kind,
            source: identity.sourceSessionID,
            ids: identity.inheritedMessageIDs,
            texts: history.map((message) =>
              message.parts.map((part) => (part.type === "text" ? part.text : "")).join(""),
            ),
            sideTree: await Session.treeInProject({ sessionID: side.id, projectID: side.projectID }),
            sourceTree: await Session.treeInProject({ sessionID: source.id, projectID: source.projectID }),
            overlay: await EffectiveConfig.overlay({ sessionID: side.id }),
          }).toEqual({
            kind: "assistant",
            source: source.id,
            ids: history.map((message) => message.info.id),
            texts: ["Explain the design", "The design uses independent sessions."],
            sideTree: [side.id],
            sourceTree: [source.id],
            overlay: { model: "test/side-chat" },
          })
          const copiedReply = history[1]!.info
          expect(copiedReply.role === "assistant" && copiedReply.acceptedInputMessageIDs).toEqual([history[0]!.info.id])
          const question = await input(side.id, "> independent sessions\n\nWhy?")
          await reply(side.id, question, "Each session owns its own execution.")
          const list = await Server.App().request(`/session/${source.id}/side-chat`, { headers })
          expect(((await list.json()) as Session.Info[]).map((item) => item.id)).toEqual([side.id])
          const view = await Server.App().request(`/session/${side.id}/conversation`, { headers })
          expect(view.status).toBe(200)
          const payload = Conversation.parse(await view.json())
          expect(payload.transcript.map((message) => message.parts[0]?.text)).toEqual([
            "Explain the design",
            "The design uses independent sessions.",
            "> independent sessions\n\nWhy?",
            "Each session owns its own execution.",
          ])
          expect((await Session.messages({ sessionID: source.id })).length).toBe(4)
          const system = await LLM.composeSystem({
            sessionID: side.id,
            agentID: "chat",
            agent: { options: {}, prompt: "Primary assistant" },
            model: await Provider.getModel("test", "side-chat", {
              config: Config.Info.parse({ provider: { test: controlledProviderDefinition("side-chat", "http://127.0.0.1:1/v1") } }),
            }),
            system: [],
          })
          expect(system.join("\n")).toContain(sideChatInstructions(identity))
          const nested = await Server.App().request(`/session/${side.id}/side-chat`, { method: "POST", headers })
          expect(nested.status).toBe(400)
          expect(await nested.json()).toMatchObject({
            name: "SideChatSourceError",
            data: { reason: "nested", sessionID: side.id },
          })
        },
      })
    }, 60_000)
  }

  test("project authority resolves an exact not-found response for a foreign source", async () => {
    await using first = await memoryProject("side-chat-source")
    await using second = await memoryProject("side-chat-other")
    const source = await Instance.provide({ directory: first.path, fn: () => Session.create({ kind: "assistant" }) })
    await Instance.provide({
      directory: second.path,
      fn: async () => {
        const response = await Server.App().request(`/session/${source.id}/side-chat`, {
          method: "POST",
          headers: { "x-opencorvus-directory": second.path },
        })
        expect(response.status).toBe(404)
        expect(await response.json()).toMatchObject({ name: "NotFoundError" })
      },
    })
  }, 60_000)

  test("task activation joins a committed orchestrator and reads the same tied history as side chat", async () => {
    await using project = await memoryProject("orchestrator-identity")
    await Instance.provide({ directory: project.path, fn: async () => {
      const root = await Session.create({ kind: "root", title: "Review" })
      const id = Identifier.ascending("task")
      Database.immediateTransaction(db => db.insert(EngineTaskTable).values({
        id, project_id: root.projectID, session_id: root.id, title: root.title, request: "Review the record.",
        source: "test", product_pillar: "code", time_created: Date.now(),
      }).run())
      const task = requireTask(id)
      const options = { kind: "orchestrator" as const, parentID: root.id, directory: project.path }
      const peer = await Session.prepareNext({ ...options, title: "Committed by the other owner" })
      const authorize = SessionPromptState.assertSessionCreationAllowed
      using concurrent = spyOn(SessionPromptState, "assertSessionCreationAllowed").mockImplementationOnce(ids => {
        authorize(ids)
        Session.persistPreparedNext(peer)
      })
      const callers = await Promise.all([taskOrchestratorSession(task), taskOrchestratorSession(task)])
      expect({
        selected: callers.map(item => item.id),
        children: (await Session.children(root.id)).map(item => item.id),
      }).toEqual({ selected: [peer.id, peer.id], children: [peer.id] })

      const historical = await Session.prepareNext({ ...options, title: "Another prior conversation" })
      Session.persistPreparedNext({ ...historical, time: peer.time })
      const latest = [peer.id, historical.id].sort().at(-1)!
      for (const sessionID of [peer.id, historical.id]) {
        const question = await input(sessionID, "Review the record.", "orchestrator")
        await reply(sessionID, question, "Review in " + sessionID, true, "orchestrator")
      }
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const owner = await taskOrchestratorSession(requireTask(id))
      const side = await Session.fork({ sessionID: root.id, purpose: "side-chat" })
      const history = await Session.messages({ sessionID: side.id })
      expect({ owner: owner.id, text: history.at(-1)?.parts.find(part => part.type === "text")?.text })
        .toEqual({ owner: latest, text: "Review in " + latest })
    } })
  }, 60_000)

  test("Task root and settled Orchestrator sessions create independent side chats from delivered Task transcripts", async () => {
    await using project = await memoryProject("side-chat-task-orchestrator")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "Camera-Ready Task" })
        await Session.mergeMetadata({ sessionID: root.id, patch: { configOverlay: { model: "test/task-side-chat" } } })
        const orchestrator = await Session.create({
          kind: "orchestrator",
          parentID: root.id,
          title: "Agent: Camera-Ready Task",
        })
        const now = Date.now()
        const operatorMessageID = Identifier.ascending("message")
        const operatorText = "Operator follow-up on Task"
        Database.immediateTransaction((db) => {
          db.insert(EngineTaskTable)
            .values({
              id: taskID,
              project_id: Instance.project.id,
              session_id: root.id,
              source: "test",
              product_pillar: "code",
              title: root.title,
              request: operatorText,
              time_created: now,
            })
            .run()
        })
        await Session.persistMessage({
          info: {
            id: operatorMessageID,
            sessionID: root.id,
            role: "user",
            author: "user",
            agent: "orchestrator",
            model: { providerID: "test", modelID: "task-side-chat" },
            time: { created: now + 1 },
            extra: {
              user_input_provenance: { surface: "task.message", literalText: operatorText },
              task_root_message: {
                protocol: "task-root-message",
                taskID,
                kind: "operator",
                operatorRequest: {
                  version: 1,
                  requestID: "req_task_side_chat_operator",
                  fingerprint: "a".repeat(64),
                },
              },
            },
          },
          parts: [
            {
              id: Identifier.ascending("part"),
              sessionID: root.id,
              messageID: operatorMessageID,
              type: "text",
              text: operatorText,
            },
          ],
        })
        const ingress = Database.immediateTransaction((db) =>
          acceptTaskRootIngressInTransaction(db, {
            taskID,
            executionEpoch: 1,
            source: "message",
            sourceID: operatorMessageID,
            semanticTurnLimit: 3,
            activationLimit: 4,
            now: Date.now(),
          }),
        )
        const commit = await prepareTaskRootMessageDelivery({
          task: requireTask(taskID),
          messageID: operatorMessageID,
          orchestratorSessionID: orchestrator.id,
        })
        commit()
        const lease = acquireTaskRootIngressLease({
          ingressID: ingress.id,
          ownerOccurrenceID: currentRuntimeOccurrenceID(),
          leaseMilliseconds: 30_000,
          now: Date.now(),
          assertControlOwnerInTransaction: () => undefined,
        })
        if (!lease.acquired) throw new Error(`Expected acquired Task-root lease, got ${lease.projection.state}`)
        await persistNaturalTaskReply({
          projectPath: project.path,
          orchestratorSessionID: orchestrator.id,
          taskID,
          wakeID: ingress.id,
          activationID: lease.activationID,
          predecessorID: ingress.id,
        })

        const headers = { "x-opencorvus-directory": project.path }
        const fromRootRes = await Server.App().request(`/session/${root.id}/side-chat`, { method: "POST", headers })
        expect(fromRootRes.status).toBe(200)
        const fromRoot = (await fromRootRes.json()) as Session.Info

        const fromOrchRes = await Server.App().request(`/session/${orchestrator.id}/side-chat`, {
          method: "POST",
          headers,
        })
        expect(fromOrchRes.status).toBe(200)
        const fromOrch = (await fromOrchRes.json()) as Session.Info

        const rootListRes = await Server.App().request(`/session/${root.id}/side-chat`, { headers })
        expect(rootListRes.status).toBe(200)
        expect(((await rootListRes.json()) as Session.Info[]).map((item) => item.id)).toEqual([fromRoot.id])

        const rootSideMessages = await Session.messages({ sessionID: fromRoot.id })
        const orchSideMessages = await Session.messages({ sessionID: fromOrch.id })
        expect({
          rootSideKind: fromRoot.kind,
          rootSideSource: SideChatIdentity.parse(fromRoot.metadata?.sideChat).sourceSessionID,
          rootSideOverlay: await EffectiveConfig.overlay({ sessionID: fromRoot.id }),
          rootSideRoles: rootSideMessages.map((m) => m.info.role),
          rootSideTexts: rootSideMessages.map((m) =>
            m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""),
          ),
          rootSideOperatorProvenance:
            rootSideMessages[0]?.info.role === "user" ? rootSideMessages[0].info.extra : undefined,
          rootSideControlExtra:
            rootSideMessages[1]?.info.role === "user" ? rootSideMessages[1].info.extra : undefined,
          rootSideAssistantActivation:
            rootSideMessages[2]?.info.role === "assistant" ? rootSideMessages[2].info.activationID : undefined,
          orchSideSource: SideChatIdentity.parse(fromOrch.metadata?.sideChat).sourceSessionID,
          orchSideCount: orchSideMessages.length,
        }).toEqual({
          rootSideKind: "assistant",
          rootSideSource: root.id,
          rootSideOverlay: { model: "test/task-side-chat" },
          rootSideRoles: ["user", "user", "assistant"],
          rootSideTexts: [
            operatorText,
            expect.stringContaining(ingress.id),
            "The requested Task check is complete.",
          ],
          rootSideOperatorProvenance: {
            user_input_provenance: { surface: "task.message", literalText: operatorText },
          },
          rootSideControlExtra: undefined,
          rootSideAssistantActivation: undefined,
          orchSideSource: orchestrator.id,
          orchSideCount: 3,
        })
      },
    })
  }, 60_000)
})
