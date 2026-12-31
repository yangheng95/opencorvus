import { describe, expect, test } from "bun:test"
import {
  consumePendingConfigReturnFocus,
  openConfigDialog,
} from "../src/services/config-dialog-control"

describe("Round 19 Slice BV pure-logic coherence contracts", () => {
  test("BV-06: openConfigDialog stores and consumes an explicit stable returnFocus target once", async () => {
    const trigger = {} as HTMLElement
    await openConfigDialog("archive", { returnFocus: trigger })
    expect(consumePendingConfigReturnFocus()).toBe(trigger)
    expect(consumePendingConfigReturnFocus()).toBeUndefined()
  })
})
