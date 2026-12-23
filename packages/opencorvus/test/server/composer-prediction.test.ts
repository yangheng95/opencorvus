import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { parsePrediction, predictionEvidence } from "@/session/composer-prediction"
import { MessageStore } from "@/session/message-store"
import { startControlledStreamingProvider, controlledProviderDefinition } from "../fixture/controlled-streaming-provider"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

const model = { providerID: "localprediction", modelID: "next-message" }
const suggestion = "哪两笔订单没有对上？"

async function prepare(directory: string, apiURL: string, agent: "chat" | "work", toolSteps = 0) {
  await fs.mkdir(path.join(directory, ".opencorvus"), { recursive: true })
  await fs.writeFile(path.join(directory, ".opencorvus", "opencorvus.jsonc"), JSON.stringify({
    model: model.providerID + "/" + model.modelID,
    composer_predictions: { enabled: true },
    enabled_providers: [model.providerID],
    provider: { [model.providerID]: controlledProviderDefinition(model.modelID, apiURL) },
  }))
  return Instance.provide({ directory, fn: async () => {
    const { id: sessionID } = await createRightSidebarConversationSession(agent)
    const start = Date.now() - 50
    const ids = [Identifier.ascending("message"), Identifier.ascending("message")]
    for (const [index, id] of ids.entries()) {
      await Session.persistMessage({
        info: { id, sessionID, role: "user", author: "user", agent, model, time: { created: start + index } },
        parts: [
          { type: "text", id: Identifier.ascending("part"), sessionID, messageID: id, text: index ? "找出具体订单" : "核对总数" },
          { type: "text", id: Identifier.ascending("part"), sessionID, messageID: id, text: "Runtime", kind: "context" },
        ],
      })
    }
    for (let step = 0; step < toolSteps; step++) {
      await Session.persistMessage({
        info: {
          id: Identifier.ascending("message"), sessionID, role: "assistant", author: agent, agent,
          parentID: ids[1]!, acceptedInputMessageIDs: ids, ...model,
          time: { created: start + 2, completed: start + 3 }, finish: "tool-calls",
          path: { cwd: directory, root: directory }, cost: 0,
          tokens: { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [],
      })
    }
    const assistantMessageID = Identifier.ascending("message")
    await Session.persistMessage({
      info: {
        id: assistantMessageID, sessionID, role: "assistant", author: agent, agent,
        parentID: ids[1]!, acceptedInputMessageIDs: ids, ...model,
        time: { created: start + 4, completed: start + 5 }, finish: "stop",
        path: { cwd: directory, root: directory }, cost: 0,
        tokens: { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: assistantMessageID, text: "总数差两笔。" }],
    })
    const history = await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID], limit: toolSteps + 3 })
    expect(JSON.parse(predictionEvidence(history.messages, 1000)!)).toEqual([
      { role: "user", text: "核对总数" }, { role: "user", text: "找出具体订单" }, { role: "assistant", text: "总数差两笔。" },
    ])
    return { sessionID, inputMessageID: ids[1]!, assistantMessageID }
  } })
}

test("predictionEvidence includes published interactive artifact summaries from completed tool-call steps", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await createRightSidebarConversationSession("chat")
      const start = Date.now() - 50
      const userID = Identifier.ascending("message")
      const stepID = Identifier.ascending("message")
      const finalID = Identifier.ascending("message")
      const artifactID = "art_r38_presentation"
      await Session.persistMessage({
        info: { id: userID, sessionID, role: "user", author: "user", agent: "chat", model, time: { created: start } },
        parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: userID, text: "Publish a deck." }],
      })
      await Session.persistMessage({
        info: {
          id: stepID, sessionID, role: "assistant", author: "chat", agent: "chat",
          parentID: userID, acceptedInputMessageIDs: [userID], ...model,
          time: { created: start + 1, completed: start + 2 }, finish: "tool-calls",
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [
          { type: "text", id: Identifier.ascending("part"), sessionID, messageID: stepID, text: "intermediate step prose" },
          { type: "interactive-artifact", id: Identifier.ascending("part"), sessionID, messageID: stepID, artifactID },
        ],
      })
      await Session.persistMessage({
        info: {
          id: finalID, sessionID, role: "assistant", author: "chat", agent: "chat",
          parentID: userID, acceptedInputMessageIDs: [userID], ...model,
          time: { created: start + 3, completed: start + 4 }, finish: "stop",
          path: { cwd: project.path, root: project.path }, cost: 0,
          tokens: { total: 10, input: 8, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: finalID, text: "Published the deck." }],
      })
      const history = await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID], limit: 10 })
      const summaries = new Map([[artifactID, { renderer: "presentation@1", title: "OpenCorvus Q1 Brief" }]])
      expect(JSON.parse(predictionEvidence(history.messages, 1000, summaries)!)).toEqual([
        { role: "user", text: "Publish a deck." },
        { role: "assistant", text: "[Published interactive artifact (presentation@1): OpenCorvus Q1 Brief]" },
        { role: "assistant", text: "Published the deck." },
      ])
    },
  })
})

function request(directory: string, source: Awaited<ReturnType<typeof prepare>>, trigger = "live") {
  const { sessionID, ...ids } = source
  return Server.App().request("/session/" + sessionID + "/composer-prediction", {
    method: "POST",
    headers: { "content-type": "application/json", "x-opencorvus-directory": directory },
    body: JSON.stringify({ ...ids, trigger }),
  })
}

test.each(["chat", "work"] as const)("streams one editable %s prediction for the exact accepted input batch", async (agent) => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true,
    promptDeltas: [{ content: '{"suggestion":' }, { content: JSON.stringify(suggestion) + "}" }],
  })
  try {
    const source = await prepare(project.path, provider.apiURL, agent)
    const responses = await Promise.all([request(project.path, source), request(project.path, source, "catch_up")])
    for (const response of responses) {
      expect(await response.json()).toEqual({
        inputMessageID: source.inputMessageID, assistantMessageID: source.assistantMessageID, suggestion, promptVersion: "v6",
      })
    }
    // The independent memory organizer may also consume the completed session.
    expect(provider.promptRequests().map(({ body }) => body)).toMatchObject([{ model: model.modelID, stream: true }])
    const changed = await request(project.path, { ...source, assistantMessageID: Identifier.ascending("message") })
    expect([changed.status, await changed.json()]).toEqual([409, { code: "PredictionSourceChanged" }])
    await using other = await memoryDirectory()
    expect((await request(other.path, source)).status).toBe(404)
  } finally {
    await provider.server.stop(true)
  }
}, 60000)

test.each([
  { content: '{"suggestion":null}', status: 200 },
  { content: '{"suggestion":"/side pick a different thread"}', status: 503 },
])("prediction output maps to the $status contract", async ({ content, status }) => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content }] })
  try {
    const source = await prepare(project.path, provider.apiURL, "chat")
    const response = await request(project.path, source)
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject(status === 200
      ? { suggestion: null, assistantMessageID: source.assistantMessageID }
      : { code: "PredictionUnavailable" })
  } finally {
    await provider.server.stop(true)
  }
}, 60000)

test("a long tool loop preserves both original inputs in the actual streamed request", async () => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ autoRelease: true, promptDeltas: [{ content: JSON.stringify({ suggestion }) }] })
  try {
    const source = await prepare(project.path, provider.apiURL, "chat", 33)
    const response = await request(project.path, source)
    expect(await response.json()).toMatchObject({ suggestion })
    const body = provider.promptRequests()[0].body as { messages: { content: string }[] }
    expect(JSON.parse(body.messages.at(-1)!.content)).toEqual([
      { role: "user", text: "核对总数" }, { role: "user", text: "找出具体订单" }, { role: "assistant", text: "总数差两笔。" },
    ])
  } finally {
    await provider.server.stop(true)
  }
}, 60000)

test.each(["unchanged", "superseded"] as const)("resolves a pending prediction when the reply is %s", async (state) => {
  await using project = await memoryDirectory()
  const provider = startControlledStreamingProvider({ promptDeltas: [{ content: JSON.stringify({ suggestion }) }] })
  try {
    const source = await prepare(project.path, provider.apiURL, "chat")
    const pending = request(project.path, source)
    const deadline = Date.now() + 30000
    while (!provider.promptRequests().length && Date.now() < deadline) await Bun.sleep(20)
    const run = provider.promptRequests()[0]!
    expect(run.kind).toBe("prompt")
    if (state === "unchanged") {
      await Bun.sleep(5_200)
      run.release()
      const result = await pending
      expect(result.status).toBe(200)
      expect(await result.json()).toMatchObject({
        inputMessageID: source.inputMessageID, assistantMessageID: source.assistantMessageID, suggestion,
      })
      return
    }
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = source.sessionID
      const id = Identifier.ascending("message")
      await Session.persistMessage({
        info: { id, sessionID, role: "user", author: "user", agent: "chat", model, time: { created: Date.now() } },
        parts: [{ type: "text", id: Identifier.ascending("part"), sessionID, messageID: id, text: "先停一下" }],
      })
    } })
    run.release()
    const result = await pending
    expect([result.status, await result.json()]).toEqual([409, { code: "PredictionSourceChanged" }])
  } finally {
    await provider.server.stop(true)
  }
}, 60000)

test("distinguishes an intentional abstention from invalid prediction data", () => {
  expect(parsePrediction('{"suggestion":null}')).toBeNull()
  expect(parsePrediction('{"suggestion":"  which build? "}')).toBe("which build?")
  for (const value of ["/goal start", "one\ntwo", "password=private-value"]) {
    expect(() => parsePrediction(JSON.stringify({ suggestion: value }))).toThrow("Invalid prediction text")
  }
})
