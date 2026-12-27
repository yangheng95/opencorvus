import { expect, test } from "bun:test"
import { WorkLedgerChangedEvent, WorkLedgerEvent, WorkLedgerChatRow, WorkLedgerTaskRow, WorkLedgerMissionRow } from "../src/index"

test.each(["browser-preview.target", "browser-preview.evidence"])("ledger preserves %s", source => {
  const event = { type: "work-ledger.changed", sourceType: "task.updated", source, taskID: "tsk_a", sequence: 17 } as const
  expect(WorkLedgerEvent.parse(JSON.parse(JSON.stringify(WorkLedgerChangedEvent.parse(event))))).toEqual(event)
})

test("the row schemas diagnose a foreign backing identifier at its field", () => {
  for (const [field, schema, input] of [
    ["id", WorkLedgerTaskRow.shape.id, "ses_task"],
    ["sessionID", WorkLedgerMissionRow.shape.sessionID, "mission-a"],
    ["sessionID", WorkLedgerChatRow.shape.sessionID, "tsk_chat"],
  ] as const) {
    const result = schema.safeParse(input)
    expect(result.error?.issues[0], field).toMatchObject({ code: "invalid_format", format: "regex" })
  }
})
