import { test, expect } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { GenomeRepository } from "../../src/rsi/genome-repo"
import { RsiAuditLog } from "../../src/rsi/audit-log"
import { RsiEventFeed } from "../../src/rsi/event-feed"
import { createRsiRoutes } from "../../src/server/routes/rsi"
import { resetMemoryDatabase } from "../fixture/memory"
test("250 offline events replay in three pages after database reopen, then report the exact expired interval", async () => {
  await resetMemoryDatabase()
  const op = (await GenomeRepository.ensureInitialized({ scope: "global" })).deployment.activationID
  const ids = Database.immediateTransaction((db) =>
    Array.from(
      { length: 250 },
      (_, i) =>
        RsiAuditLog.recordInTransaction(
          db,
          {
            scope: "global",
            title: "audit " + i,
            summary: "test",
            status: "ok",
            action: "policy_update",
            actor: "user",
            now: 10,
          },
          op,
          "audit",
        ).auditID,
    ),
  )
  Database.close()
  const first = RsiEventFeed.page({ limit: 100, after: 0 })
  const second = RsiEventFeed.page({ limit: 100, after: first.nextCursor })
  const third = RsiEventFeed.page({ limit: 100, after: second.nextCursor })
  expect([first, second, third].map((p) => [p.nextCursor, p.highWatermark, p.hasMore])).toEqual([
    [100, 250, true],
    [200, 250, true],
    [250, 250, false],
  ])
  expect([...first.events, ...second.events, ...third.events].map((e) => e.auditID)).toEqual(ids)
  expect(RsiEventFeed.page({ limit: 10, after: 1, scope: "project", projectID: "another" })).toMatchObject({
    events: [],
    nextCursor: 250,
    hasMore: false,
  })
  const api = createRsiRoutes("gateway")
  const logs = await api.request(
    "/logs?beforeSeq=248&action=policy_update&operationID=" + op + "&correlationID=" + op + "&limit=2",
  )
  expect(await logs.json()).toMatchObject({ logs: [{ seq: 247 }, { seq: 246 }], nextBeforeSeq: 246 })
  Database.immediateTransaction((db) => db.run(sql`DELETE FROM rsi_event WHERE seq<=20`))
  const expired = await api.request("/events?after=3")
  expect(expired.status).toBe(410)
  expect(await expired.json()).toMatchObject({
    error: {
      code: "event_cursor_expired",
      gap: { from: 4, to: 20 },
      retainedFrom: 20,
      earliestSeq: 21,
      history: "/gateway/rsi/logs",
    },
  })
  expect(RsiEventFeed.page({ after: 20, limit: 1, recover: true })).toMatchObject({
    nextCursor: 21,
    recovery: [{ deployment: { activationID: op } }],
  })
  await resetMemoryDatabase()
})
