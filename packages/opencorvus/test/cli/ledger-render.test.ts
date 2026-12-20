import { local } from "../../src/cli/interactive/i18n"
import { expect, test } from "bun:test"
import type { WorkLedgerRow } from "@opencorvus-ai/transport-protocol"
import { renderLedgerRow } from "../../src/cli/cmd/ledger"

const task = {
  kind: "task",
  id: "tsk_one",
  title: "Ship the migration",
  description: "",
  directory: "C:\\repo",
  created: 1,
  started: 1,
  updated: 2,
  pinned: false,
  cancellationStatus: "none",
  activityStatus: "inactive",
  priority: "normal",
  source: "api",
  productPillar: "code",
  pendingInteractions: 0,
} satisfies WorkLedgerRow

test("a Task row reports runtime activity cleanly", () => {
  expect(renderLedgerRow(task)).toEqual([
    local("task     tsk_one  Inactive  Ship the migration", "任务     tsk_one  未运行  Ship the migration"),
  ])
})

test("a Task blocked on an operator decision is marked, not silently listed as running", () => {
  const blocked = { ...task, activityStatus: "running", pendingInteractions: 2 } as const
  const [line] = renderLedgerRow(blocked satisfies WorkLedgerRow)

  expect(line).toContain(local("Running", "执行中"))
  expect(line).toContain(local("2 pending interaction(s)", "2 项待处理"))
})

test("a cancelling Task is distinguished from a settled one", () => {
  const cancelling = { ...task, activityStatus: "running", cancellationStatus: "cancelling" } as const
  expect(renderLedgerRow(cancelling satisfies WorkLedgerRow)[0]).toContain(local("(Cancelling)", "(取消中)"))
})

test("Mission tasks render nested under their Mission rather than flattened", () => {
  const mission = {
    kind: "mission",
    id: "m1",
    missionID: "m1",
    sessionID: "ses_1",
    title: "Quarterly review",
    directory: "C:\\repo",
    created: 1,
    started: 1,
    updated: 2,
    pinned: true,
    interruptible: true,
    outcome: null,
    productPillar: "work",
    taskStats: { total: 1, running: 1, inactive: 0 },
    pendingInteractions: 1,
    tasks: [{ ...task, missionID: "m1", missionSessionID: "ses_1" }],
  } satisfies WorkLedgerRow

  const lines = renderLedgerRow(mission)

  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain(local("📌 mission  m1", "📌 使命  m1"))
  expect(lines[0]).toContain(local("1 running / 1 tasks", "1 运行中 / 1 个任务"))
  expect(lines[0]).toContain(local("1 pending interaction(s)", "1 项待处理"))
  // The nested Task keeps its Mission's indentation so ownership stays visible.
  expect(lines[1]).toStartWith(local("  task     tsk_one", "  任务     tsk_one"))
})
