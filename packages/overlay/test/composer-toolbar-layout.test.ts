import { describe, expect, test } from "bun:test"
import { resolveComposerToolbarLayout } from "../src/components/composer-resizer"

describe("resolveComposerToolbarLayout", () => {
  test("keeps active-conversation toolbar labels visible at split-dock widths", () => {
    expect(resolveComposerToolbarLayout(455, { conversationActive: true, keepInline: false })).toBe("full")
    expect(resolveComposerToolbarLayout(420, { conversationActive: true, keepInline: false })).toBe("full")
    expect(resolveComposerToolbarLayout(419, { conversationActive: true, keepInline: false })).toBe("icons")
    expect(resolveComposerToolbarLayout(340, { conversationActive: true, keepInline: false })).toBe("icons")
    expect(resolveComposerToolbarLayout(339, { conversationActive: true, keepInline: false })).toBe("overflow")
  })

  test("preserves new-chat breakpoints and keeps inline layout while a popover is open", () => {
    expect(resolveComposerToolbarLayout(520, { conversationActive: false, keepInline: false })).toBe("full")
    expect(resolveComposerToolbarLayout(519, { conversationActive: false, keepInline: false })).toBe("icons")
    expect(resolveComposerToolbarLayout(419, { conversationActive: false, keepInline: false })).toBe("overflow")
    expect(resolveComposerToolbarLayout(300, { conversationActive: true, keepInline: true })).toBe("icons")
  })
})
