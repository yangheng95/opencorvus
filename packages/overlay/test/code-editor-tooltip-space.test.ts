import { describe, expect, test } from "bun:test"
import {
  CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
  clampCodeEditorTooltipSpace,
} from "../src/components/ui/code-editor-theme"

describe("clampCodeEditorTooltipSpace", () => {
  test("insets tooltip bounds symmetrically inside a standard desktop viewport", () => {
    expect(clampCodeEditorTooltipSpace(1280, 720)).toEqual({
      top: CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
      left: CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
      right: 1280 - CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
      bottom: 720 - CODE_EDITOR_TOOLTIP_EDGE_INSET_PX,
    })
  })

  test("respects a custom positive edge inset", () => {
    expect(clampCodeEditorTooltipSpace(1000, 600, 16)).toEqual({
      top: 16,
      left: 16,
      right: 984,
      bottom: 584,
    })
  })

  test("clamps inset to half the viewport when the window is narrower than twice the inset", () => {
    expect(clampCodeEditorTooltipSpace(10, 6, 8)).toEqual({
      top: 3,
      left: 5,
      right: 5,
      bottom: 3,
    })
  })

  test("normalizes non-positive and non-finite viewport sizes to zero bounds", () => {
    expect(clampCodeEditorTooltipSpace(0, -100, 8)).toEqual({
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    })
    expect(clampCodeEditorTooltipSpace(Number.NaN, Number.POSITIVE_INFINITY, -4)).toEqual({
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    })
  })
})
