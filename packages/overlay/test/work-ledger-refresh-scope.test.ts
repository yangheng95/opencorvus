import { expect, test } from "bun:test"
import { workLedgerRefreshScope } from "../src/services/work-ledger"

const selected = { kind: "session", id: "ses_selected" } as const

test("a selected Mission Session update refreshes its exact reader and the Mission board", () => {
  expect(workLedgerRefreshScope({ sessionID: selected.id }, selected)).toEqual({ selection: true, missionBoard: true })
})

test("identified sidebar conversations refresh the exact selected conversation", () => {
  for (const experience of ["chat", "work"] as const) {
    const change = { sessionID: selected.id, conversationExperience: experience }
    expect(workLedgerRefreshScope(change, selected)).toEqual({ selection: true, missionBoard: false })
  }
})

test("a peer Mission Session update refreshes the global Mission board", () => {
  expect(workLedgerRefreshScope({ sessionID: "ses_peer" }, selected)).toEqual({
    selection: false, missionBoard: true,
  })
})

test("Task events can refresh a selected Mission and its child projections", () => {
  expect(workLedgerRefreshScope({
    taskID: "task_child",
    sessionID: "ses_task_root",
  }, selected)).toEqual({ selection: true, missionBoard: true })
})

test("activity targets the emitting root across foreground, pending input and final status", () => {
  for (const sourceType of ["session.updated", "question.asked", "question.replied", "agent.execution.lifecycle"]) {
    const change = { sessionID: selected.id, sourceType }
    expect(workLedgerRefreshScope(change, selected)).toEqual({
      selection: true, missionBoard: true, sessionID: selected.id,
    })
    expect(workLedgerRefreshScope({ ...change, conversationExperience: "work" }, null)).toEqual({
      selection: false, missionBoard: false, sessionID: selected.id,
    })
  }
})

test("membership changes and child activity invalidate the complete list", () => {
  const activity = { sessionID: selected.id, sourceType: "session.updated" }
  for (const change of [
    { ...activity, titleChanged: true }, { ...activity, archiveUpdated: true },
    { ...activity, sourceType: "session.created" }, { ...activity, sourceType: "session.deleted" },
    { ...activity, taskID: "tsk_child" }, { ...activity, forkSourceSessionID: "ses_parent" },
  ]) {
    expect(workLedgerRefreshScope(change, selected)).toEqual({ selection: true, missionBoard: true })
  }
})

test("connection and project notifications refresh the selected and global projections", () => {
  expect(workLedgerRefreshScope(undefined, selected)).toEqual({ selection: true, missionBoard: true })
  expect(workLedgerRefreshScope({}, selected)).toEqual({ selection: true, missionBoard: true })
  expect(workLedgerRefreshScope(undefined, null)).toEqual({ selection: false, missionBoard: true })
})

test("a new project refreshes its own directory while a moved or reused project needs a complete read", () => {
  const existing = [{ id: "prj_north", directory: "C:/events/north" }]
  const added = { sourceType: "project.updated", projectID: "prj_south", directory: "C:/events/south" }
  const scope = (change: typeof added) => workLedgerRefreshScope(change, selected, undefined, existing)
  expect(scope(added)).toEqual({ selection: false, missionBoard: false, addedDirectory: "C:/events/south" })
  const complete = { selection: true, missionBoard: true }
  expect(scope({ ...added, projectID: "prj_north" })).toEqual(complete)
  expect(scope({ ...added, directory: "C:\\events\\north" })).toEqual(complete)
  expect(scope({ ...added, sourceType: "project.deleted" })).toEqual(complete)
  expect(workLedgerRefreshScope(added, selected, undefined, [])).toEqual(complete)
})
