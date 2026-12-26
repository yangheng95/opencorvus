import { expect, test } from "bun:test"
import { WorkLedgerChangedEvent, WorkLedgerEvent } from "../src/index"

test.each(["browser-preview.target", "browser-preview.evidence"])("ledger preserves %s", source => {
  const event = { type: "work-ledger.changed", sourceType: "task.updated", source, taskID: "task-a", sequence: 17 } as const
  expect(WorkLedgerEvent.parse(JSON.parse(JSON.stringify(WorkLedgerChangedEvent.parse(event))))).toEqual(event)
})
