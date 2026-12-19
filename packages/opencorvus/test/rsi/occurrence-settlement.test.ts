import { test, expect } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { settleOccurrence, type RuntimeOccurrence } from "../../src/rsi/occurrence"
import { FrictionCollector } from "../../src/rsi/friction-collector"
import { rsiProject } from "./project"

test("overlapping terminal observers retain two ingress dispositions and one parallel Mission closure", async () => {
  await using project = await rsiProject("observer")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "root" })
      const mission = await Session.create({
        kind: "mission",
        metadata: {
          mission: {
            id: "m",
            channelKey: "mission:m",
            cwd: Instance.directory,
            productPillar: "code",
            visibleExpertSquadIDs: ["code"],
          },
        },
      })
      const projectID = Instance.project.id
      const a: RuntimeOccurrence = {
        projectID,
        kind: "task",
        taskID: "t",
        sessionID: session.id,
        ingressID: "request",
        dispositionID: "first",
      }
      const b: RuntimeOccurrence = { ...a, ingressID: "retry", dispositionID: "second" }
      const c: RuntimeOccurrence = {
        kind: "mission",
        missionID: "m",
        sessionID: mission.id,
        closureOperationID: "closed",
        projectID,
      }
      for (const slice of [[a, b], [b, c], [c]])
        Database.immediateTransaction((db) => slice.forEach((x) => settleOccurrence(db, x)))
      const events = Database.use((db) =>
        db.all<{ id: string }>(
          sql`SELECT coalesce(json_extract(request,'$.dispositionID'),json_extract(request,'$.closureOperationID')) id FROM rsi_operation WHERE scope_key=${"project:" + projectID} AND kind='observe' ORDER BY rowid`,
        ),
      )
      expect(events.map((e) => e.id)).toEqual(["first", "second", "closed"])
    },
  })
})
test("same-target failure, repair and verification give structural recovery", () => {
  const row = { part: "1", tool: "bash", target: "check", result: "failure", ok: false, seq: 1 }
  expect(
    FrictionCollector.signals([
      row,
      { ...row, part: "2", seq: 2, ok: true, tool: "edit", change: "assistant", files: ["result.json"] },
      { ...row, part: "3", seq: 3, ok: true, verification: "accepted" },
    ]),
  ).toContainEqual({ kind: "verified_error_recovery", parts: ["1", "2", "3"], target: "check" })
})
test("three low requests beyond thirty calibrated observations", () => {
  expect(
    FrictionCollector.cacheRegression(
      Array.from({ length: 33 }, (_, i) => ({
        key: "k",
        at: i,
        ratio: i < 30 ? 0.85 : 0.4,
        prefix: 1000 + i,
        catalog: "c",
      })),
    ),
  ).toMatchObject({ samples: 30, center: 0.85, mad: 0, prefixDelta: 3 })
})
