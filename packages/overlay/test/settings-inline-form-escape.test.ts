import { describe, expect, test } from "bun:test"
import { handleInlineFormEscape, type InlineFormEscapeEventLike } from "../src/components/settings/inline-form-escape"

function makeKeyEvent(overrides: Partial<InlineFormEscapeEventLike> = {}) {
  let prevented = false
  let stopped = false
  const event: InlineFormEscapeEventLike = {
    key: "Escape",
    defaultPrevented: false,
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault() {
      prevented = true
    },
    stopPropagation() {
      stopped = true
    },
    ...overrides,
  }
  return {
    event,
    state: () => ({ prevented, stopped }),
  }
}

describe("handleInlineFormEscape", () => {
  test("consumes plain Escape and dismisses the inline form", () => {
    let dismissed = 0
    const { event, state } = makeKeyEvent()
    const handled = handleInlineFormEscape(event, () => {
      dismissed++
    })
    expect(handled).toBe(true)
    expect(state()).toEqual({ prevented: true, stopped: true })
    expect(dismissed).toBe(1)
  })

  test("consumes Escape while busy to keep Settings open and preserve in-flight form state", () => {
    let dismissed = 0
    const { event, state } = makeKeyEvent()
    const handled = handleInlineFormEscape(
      event,
      () => {
        dismissed++
      },
      true,
    )
    expect(handled).toBe(true)
    expect(state()).toEqual({ prevented: true, stopped: true })
    expect(dismissed).toBe(0)
  })

  test("defers when an inner popup already handled Escape or IME composition is active", () => {
    let dismissed = 0
    const alreadyHandled = makeKeyEvent({ defaultPrevented: true })
    expect(handleInlineFormEscape(alreadyHandled.event, () => { dismissed++ })).toBe(false)
    expect(alreadyHandled.state()).toEqual({ prevented: false, stopped: false })

    const composing = makeKeyEvent({ isComposing: true })
    expect(handleInlineFormEscape(composing.event, () => { dismissed++ })).toBe(false)
    expect(composing.state()).toEqual({ prevented: false, stopped: false })

    const webkitImeProcess = makeKeyEvent({ isComposing: false, keyCode: 229 })
    expect(handleInlineFormEscape(webkitImeProcess.event, () => { dismissed++ })).toBe(false)
    expect(webkitImeProcess.state()).toEqual({ prevented: false, stopped: false })

    const modified = makeKeyEvent({ ctrlKey: true })
    expect(handleInlineFormEscape(modified.event, () => { dismissed++ })).toBe(false)
    expect(dismissed).toBe(0)
  })
})
