import { describe, expect, test } from "bun:test"
import { BLOCKING_MODAL_LAYER_SELECTOR, hasBlockingModalLayer } from "../src/utils/top-layer"

function stubDocument(options: { matched?: boolean; bodyPointerEvents?: string } = {}) {
  let receivedSelector = ""
  const doc = {
    querySelector(selector: string) {
      receivedSelector = selector
      return options.matched ? ({} as Element) : null
    },
    body: {
      style: {
        pointerEvents: options.bodyPointerEvents ?? "",
      },
    },
  }
  return { doc, selector: () => receivedSelector }
}

describe("hasBlockingModalLayer", () => {
  test("reports false when neither modal overlay selector nor pointer-blocking body state is active", () => {
    const { doc, selector } = stubDocument()
    expect(hasBlockingModalLayer(doc)).toBe(false)
    expect(selector()).toBe(BLOCKING_MODAL_LAYER_SELECTOR)
  })

  test("reports true when a dialog, alertdialog, expanded dropdown menu, or select overlay is matched", () => {
    const { doc } = stubDocument({ matched: true })
    expect(hasBlockingModalLayer(doc)).toBe(true)
    expect(BLOCKING_MODAL_LAYER_SELECTOR).toContain(".dialog")
    expect(BLOCKING_MODAL_LAYER_SELECTOR).toContain('[role="alertdialog"]')
    expect(BLOCKING_MODAL_LAYER_SELECTOR).toContain('.oc-menu[role="menu"][data-expanded]')
    expect(BLOCKING_MODAL_LAYER_SELECTOR).toContain(".oc-select-content[data-expanded]")
  })

  test("reports true when Kobalte disables body pointer events for an active modal layer", () => {
    const { doc } = stubDocument({ matched: false, bodyPointerEvents: "none" })
    expect(hasBlockingModalLayer(doc)).toBe(true)
  })
})
