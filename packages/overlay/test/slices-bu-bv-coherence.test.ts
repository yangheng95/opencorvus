import { describe, expect, test } from "bun:test"
import { clampStackedSplitRatio } from "../src/components/right-dock/split-interactions"
import {
  consumePendingConfigReturnFocus,
  openConfigDialog,
} from "../src/services/config-dialog-control"

describe("Round 19 Slice BV pure-logic coherence contracts", () => {
  test("BV-05: clampStackedSplitRatio reserves wrapped pane chrome and readable content height", () => {
    // At 640px body height where secondary editor chrome + readable lines need 260px,
    // dragging all the way to the bottom (raw=0.95) clamps to keep >=260px (~40.6%) for secondary.
    const clampedBottom = clampStackedSplitRatio(0.95, 640, 180, 260)
    expect(clampedBottom).toBeCloseTo(1 - 260 / 640, 5)
    expect((1 - clampedBottom) * 640).toBeGreaterThanOrEqual(260)

    // Dragging to the top (raw=0.05) clamps to keep >=180px (~28.1%) for primary.
    const clampedTop = clampStackedSplitRatio(0.05, 640, 180, 260)
    expect(clampedTop).toBeCloseTo(180 / 640, 5)
    expect(clampedTop * 640).toBeGreaterThanOrEqual(180)

    // Mid-range values pass through unchanged.
    expect(clampStackedSplitRatio(0.5, 640, 180, 260)).toBe(0.5)

    // Extreme chrome requirements cap each side's minimum at 45% so the handle stays usable.
    expect(clampStackedSplitRatio(0.95, 300, 250, 250)).toBeCloseTo(0.55, 5)
    expect(clampStackedSplitRatio(0.05, 300, 250, 250)).toBeCloseTo(0.45, 5)
  })

  test("BV-06: openConfigDialog stores and consumes an explicit stable returnFocus target once", async () => {
    const trigger = {} as HTMLElement
    await openConfigDialog("archive", { returnFocus: trigger })
    expect(consumePendingConfigReturnFocus()).toBe(trigger)
    expect(consumePendingConfigReturnFocus()).toBeUndefined()
  })
})
