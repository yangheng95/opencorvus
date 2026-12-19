import { test, expect } from "bun:test"
import { Database, sql } from "../../src/storage/db"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionEventLog } from "../../src/session/event-log"
import { EvalBank } from "../../src/rsi/eval-bank"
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
test("task replay starts at the first snapshot in each settled interval across control handoffs", async () => {
  await using project = await rsiProject("control handoffs")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const task = await Session.create({ kind: "root" })
      const other = await Session.create({ kind: "root" })
      const capture = (sessionID: string, refID: string, snapshotTreeOID: string) =>
        SessionEventLog.append({
          sessionID,
          kind: "session_control",
          refID,
          payload: { control_kind: "rsi_workspace", workspace: { snapshotTreeOID } },
        })
      const settle = (ingressID: string) =>
        Database.immediateTransaction((db) =>
          settleOccurrence(db, {
            projectID: Instance.project.id,
            kind: "task",
            taskID: "square",
            sessionID: task.id,
            ingressID,
            dispositionID: "resolved-" + ingressID,
            terminal: "resolved",
          }),
        )
      capture(other.id, "parallel", "unrelated")
      capture(task.id, "request", "initial")
      capture(task.id, "inspection", "edited")
      capture(task.id, "delivery", "published")
      const first = settle("delivery")
      capture(task.id, "followup", "revised")
      capture(task.id, "review", "verified")
      const second = settle("review")
      const trees = Database.use((db) =>
        db.all(sql`SELECT json_extract(${EvalBank.initialWorkspace},'$.snapshotTreeOID') tree
          FROM rsi_operation o WHERE o.id IN (${first},${second}) ORDER BY o.rowid`),
      )
      expect(trees).toEqual([{ tree: "initial" }, { tree: "revised" }])
    },
  })
}, 30000)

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
  ).toMatchObject({ samples: 30, center: 0.85, mad: 0, robustSigma: 0, prefixDelta: 17.5 })
})
