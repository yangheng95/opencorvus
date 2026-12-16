import { afterEach, expect, test } from "bun:test"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { UsageLedger } from "../../src/usage"
import { readSessionStats } from "../../src/usage/session-stats"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const model = { providerID: "ledger-provider", modelID: "vision" }
const tokens = { input: 20, output: 7, reasoning: 3, cache: { read: 60, write: 10 }, total: 100 }

test("forked conversations keep their historical transcript and count each original action and ledger call once", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const now = Date.now() - 10
      const parentID = Identifier.ascending("message")
      await Session.persistMessage({
        info: { id: parentID, sessionID, role: "user", author: "user", agent: "chat", model, time: { created: now } },
        parts: [
          { id: Identifier.ascending("part"), sessionID, messageID: parentID, type: "text", text: "Check the image" },
        ],
      })
      const messageID = Identifier.ascending("message")
      await Session.persistMessage({
        info: {
          id: messageID,
          parentID,
          sessionID,
          role: "assistant",
          author: "chat",
          agent: "chat",
          ...model,
          path: { cwd: project.path, root: project.path },
          time: { created: now, completed: now + 2 },
          cost: 0.5,
          tokens,
          finish: "stop",
        },
        parts: [
          {
            id: Identifier.ascending("part"),
            messageID,
            sessionID,
            type: "tool",
            callID: "read-source",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "image.png" },
              output: "image",
              title: "Read image",
              metadata: {},
              time: { start: now, end: now + 1 },
            },
          },
        ],
      })
      UsageLedger.record({
        ...model,
        sessionID,
        purpose: "session",
        tokens,
        costUSD: 0.5,
        billing: { status: "priced" },
      })
      const fork = await Session.fork({ sessionID })
      const copy = await Session.fork({ sessionID: fork.id, purpose: "side-chat" })
      expect((await Session.messages({ sessionID: copy.id })).map((m) => m.info.role)).toEqual(["user", "assistant"])

      const before = readSessionStats()
      expect(before).toMatchObject({
        totalSessions: 3,
        totalMessages: 2,
        tools: [{ tool: "read", count: 1 }],
        medianTokensPerSession: 0,
        summary: { calls: 1, costUSD: 0.5, tokens: { input: 20, cacheRead: 60, cacheWrite: 10, total: 100 } },
      })
      for (const costUSD of [0.25, 0.75]) {
        UsageLedger.record({
          ...model,
          sessionID: copy.id,
          purpose: "session",
          tokens,
          costUSD,
          billing: { status: "priced" },
        })
      }
      const after = readSessionStats()
      expect(after).toMatchObject({
        totalSessions: 3,
        totalMessages: 2,
        tokensPerSession: 100,
        medianTokensPerSession: 100,
        summary: {
          calls: 3,
          costUSD: 1.5,
          tokens: { input: 60, output: 21, reasoning: 9, cacheRead: 180, cacheWrite: 30, total: 300 },
        },
      })
      expect(after.models).toEqual([{ ...model, share: 1, summary: after.summary }])
    },
  })
}, 60_000)

test("usage follows project ownership and event time even when the same session spans the cutoff", async () => {
  await using a = await memoryProject("scope-a")
  await using b = await memoryProject("scope-b")
  const create = (directory: string) => Instance.provide({ directory, fn: () => Session.create({ kind: "assistant" }) })
  const first = await create(a.path)
  const other = await create(b.path)
  const now = Date.now()
  const start = now - 86_400_000
  for (const [sessionID, occurredAt, priced] of [
    [first.id, start - 1, true],
    [first.id, start, false],
    [first.id, now, true],
    [first.id, now + 1, true],
    [other.id, now, true],
  ] as const) {
    UsageLedger.record({
      ...model,
      sessionID,
      occurredAt,
      purpose: "session",
      tokens,
      costUSD: priced ? 1 : 0,
      billing: { status: priced ? "priced" : "unpriced" },
    })
  }
  UsageLedger.record({
    ...model,
    occurredAt: now,
    purpose: "metric-judge",
    tokens,
    costUSD: 3,
    billing: { status: "priced" },
  })
  expect(readSessionStats({ now, days: 1, projectID: first.projectID })).toMatchObject({
    totalSessions: 1,
    days: 1,
    tokensPerSession: 200,
    medianTokensPerSession: 200,
    summary: { calls: 2, costUSD: 1, tokens: { total: 200 }, billing: { percent: 50 } },
  })
  expect(readSessionStats({ now, days: 1 })).toMatchObject({
    totalSessions: 2,
    tokensPerSession: 150,
    medianTokensPerSession: 150,
    summary: { calls: 3, tokens: { total: 300 } },
  })
}, 60_000)
