import { describe, expect, test } from "bun:test"
import { matchesHotkey } from "../src/solid/hotkey"
import {
  containDismissableLayerEscape,
  guardModifiedMenuTriggerKey,
  guardModifiedSearchEscape,
  guardNativeFormEnter,
  isFormSubmitShortcut,
  isImeKeyboardEvent,
  isPlainEscapeKey,
  resolveClearableSearchEscape,
  resolveDocumentFindKeyAction,
  shouldStopDropdownFormKeyDown,
} from "../src/utils/keyboard"

describe("keyboard event helpers", () => {
  test("detects IME composition from isComposing or macOS WebKit Process keyCode 229", () => {
    expect(isImeKeyboardEvent({ isComposing: true, keyCode: 13 })).toBe(true)
    expect(isImeKeyboardEvent({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isImeKeyboardEvent({ isComposing: false, keyCode: 27 })).toBe(false)
  })

  test("resolves clearable search Escape to clear non-empty input before closing", () => {
    expect(resolveClearableSearchEscape("filter")).toBe("clear")
    expect(resolveClearableSearchEscape("")).toBe("close")
  })

  test("stops dropdown-hosted form keys for editing and IME Escape while letting plain Escape dismiss the menu", () => {
    expect(shouldStopDropdownFormKeyDown({ key: "a", isComposing: false, keyCode: 65 })).toBe(true)
    expect(shouldStopDropdownFormKeyDown({ key: "ArrowDown", isComposing: false, keyCode: 40 })).toBe(true)
    expect(shouldStopDropdownFormKeyDown({ key: "Escape", isComposing: true, keyCode: 27 })).toBe(true)
    expect(shouldStopDropdownFormKeyDown({ key: "Escape", isComposing: false, keyCode: 229 })).toBe(true)
    expect(shouldStopDropdownFormKeyDown({ key: "Escape", isComposing: false, keyCode: 27 })).toBe(false)
  })

  test("matches single-line Enter and multiline Ctrl/Cmd+Enter while guarding IME and modifiers", () => {
    expect(isFormSubmitShortcut({ key: "Enter" })).toBe(true)
    expect(isFormSubmitShortcut({ key: "Enter", ctrlKey: true })).toBe(true)
    expect(isFormSubmitShortcut({ key: "Enter", metaKey: true })).toBe(true)
    expect(isFormSubmitShortcut({ key: "Enter", shiftKey: true })).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", altKey: true })).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", isComposing: true })).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", keyCode: 229 })).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", defaultPrevented: true })).toBe(false)

    expect(isFormSubmitShortcut({ key: "Enter" }, true)).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", ctrlKey: true }, true)).toBe(true)
    expect(isFormSubmitShortcut({ key: "Enter", metaKey: true }, true)).toBe(true)
    expect(isFormSubmitShortcut({ key: "Enter", ctrlKey: true, shiftKey: true }, true)).toBe(false)
    expect(isFormSubmitShortcut({ key: "Enter", ctrlKey: true, keyCode: 229 }, true)).toBe(false)
  })

  test("prevents accidental native form submission for IME Enter and modified single-line input Enter", () => {
    let prevented = 0
    const preventDefault = () => { prevented++ }
    const inputTarget = { tagName: "INPUT" } as unknown as EventTarget
    const textareaTarget = { tagName: "TEXTAREA" } as unknown as EventTarget

    expect(guardNativeFormEnter({ key: "Enter", isComposing: true, preventDefault })).toBe(true)
    expect(guardNativeFormEnter({ key: "Enter", isComposing: false, keyCode: 229, preventDefault })).toBe(true)
    expect(guardNativeFormEnter({ key: "Enter", shiftKey: true, target: inputTarget, preventDefault })).toBe(true)
    expect(guardNativeFormEnter({ key: "Enter", altKey: true, target: inputTarget, preventDefault })).toBe(true)
    expect(guardNativeFormEnter({ key: "Enter", ctrlKey: true, target: inputTarget, preventDefault })).toBe(true)
    expect(guardNativeFormEnter({ key: "Enter", metaKey: true, target: inputTarget, preventDefault })).toBe(true)
    expect(prevented).toBe(6)

    expect(guardNativeFormEnter({ key: "Enter", isComposing: false, keyCode: 13, target: inputTarget, preventDefault })).toBe(false)
    expect(guardNativeFormEnter({ key: "Enter", shiftKey: true, target: textareaTarget, preventDefault })).toBe(false)
    expect(guardNativeFormEnter({ key: "Enter", ctrlKey: true, target: textareaTarget, preventDefault })).toBe(false)
    expect(guardNativeFormEnter({ key: "a", isComposing: true, target: inputTarget, preventDefault })).toBe(false)
    expect(prevented).toBe(6)
  })

  test("matchesHotkey rejects IME events and enforces exact Escape modifier guards", () => {
    const plainEscape = { key: "Escape", cmdOrCtrl: false, alt: false, shift: false } as const
    const base = { key: "Escape", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }

    expect(matchesHotkey(plainEscape, base)).toBe(true)
    expect(matchesHotkey(plainEscape, { ...base, ctrlKey: true })).toBe(false)
    expect(matchesHotkey(plainEscape, { ...base, metaKey: true })).toBe(false)
    expect(matchesHotkey(plainEscape, { ...base, altKey: true })).toBe(false)
    expect(matchesHotkey(plainEscape, { ...base, shiftKey: true })).toBe(false)
    expect(matchesHotkey(plainEscape, { ...base, isComposing: true })).toBe(false)
    expect(matchesHotkey(plainEscape, { ...base, keyCode: 229 })).toBe(false)

    const ctrlDigit = { key: "1", ctrl: true, meta: false, alt: false, shift: false } as const
    expect(matchesHotkey(ctrlDigit, { ...base, key: "1", ctrlKey: true })).toBe(true)
    expect(matchesHotkey(ctrlDigit, { ...base, key: "1", ctrlKey: true, metaKey: true })).toBe(false)
    expect(matchesHotkey(ctrlDigit, { ...base, key: "1", ctrlKey: true, altKey: true })).toBe(false)
    expect(matchesHotkey(ctrlDigit, { ...base, key: "1", ctrlKey: true, shiftKey: true })).toBe(false)
  })

  test("isPlainEscapeKey matches only unmodified non-IME Escape", () => {
    expect(isPlainEscapeKey({ key: "Escape" })).toBe(true)
    expect(isPlainEscapeKey({ key: "Escape", ctrlKey: true })).toBe(false)
    expect(isPlainEscapeKey({ key: "Escape", metaKey: true })).toBe(false)
    expect(isPlainEscapeKey({ key: "Escape", altKey: true })).toBe(false)
    expect(isPlainEscapeKey({ key: "Escape", shiftKey: true })).toBe(false)
    expect(isPlainEscapeKey({ key: "Escape", isComposing: true })).toBe(false)
    expect(isPlainEscapeKey({ key: "Escape", keyCode: 229 })).toBe(false)
    expect(isPlainEscapeKey({ key: "Enter" })).toBe(false)
  })

  test("guardModifiedSearchEscape prevents native search clear only for modified non-IME Escape", () => {
    let prevented = 0
    const preventDefault = () => { prevented++ }

    expect(guardModifiedSearchEscape({ key: "Escape", ctrlKey: true, preventDefault })).toBe(true)
    expect(guardModifiedSearchEscape({ key: "Escape", altKey: true, preventDefault })).toBe(true)
    expect(guardModifiedSearchEscape({ key: "Escape", shiftKey: true, preventDefault })).toBe(true)
    expect(guardModifiedSearchEscape({ key: "Escape", metaKey: true, preventDefault })).toBe(true)
    expect(prevented).toBe(4)

    expect(guardModifiedSearchEscape({ key: "Escape", preventDefault })).toBe(false)
    expect(guardModifiedSearchEscape({ key: "Escape", isComposing: true, ctrlKey: true, preventDefault })).toBe(false)
    expect(guardModifiedSearchEscape({ key: "Escape", keyCode: 229, ctrlKey: true, preventDefault })).toBe(false)
    expect(guardModifiedSearchEscape({ key: "Enter", ctrlKey: true, preventDefault })).toBe(false)
    expect(prevented).toBe(4)
  })

  test("resolveDocumentFindKeyAction enforces plain Escape, staged clear in input, and find navigation", () => {
    expect(resolveDocumentFindKeyAction({ key: "f", ctrlKey: true }, { opened: false, query: "", inInput: false })).toBe("open")
    expect(resolveDocumentFindKeyAction({ key: "Escape", ctrlKey: true }, { opened: true, query: "", inInput: true })).toBeNull()
    expect(resolveDocumentFindKeyAction({ key: "Escape", shiftKey: true }, { opened: true, query: "", inInput: false })).toBeNull()
    expect(resolveDocumentFindKeyAction({ key: "Escape", keyCode: 229 }, { opened: true, query: "", inInput: true })).toBeNull()
    expect(resolveDocumentFindKeyAction({ key: "Escape" }, { opened: true, query: "Round", inInput: true })).toBeNull()
    expect(resolveDocumentFindKeyAction({ key: "Escape" }, { opened: true, query: "", inInput: true })).toBe("close")
    expect(resolveDocumentFindKeyAction({ key: "Escape" }, { opened: true, query: "Round", inInput: false })).toBe("close")
    expect(resolveDocumentFindKeyAction({ key: "Enter" }, { opened: true, query: "Round", inInput: true })).toBe("step-next")
    expect(resolveDocumentFindKeyAction({ key: "Enter", shiftKey: true }, { opened: true, query: "Round", inInput: true })).toBe("step-previous")
    expect(resolveDocumentFindKeyAction({ key: "F3" }, { opened: true, query: "   ", inInput: false })).toBe("open")
  })

  test("guardModifiedMenuTriggerKey stops modified and IME menu trigger keys while passing plain keys through", () => {
    let stopped = 0
    const stopPropagation = () => { stopped++ }

    expect(guardModifiedMenuTriggerKey({ key: "ArrowDown", altKey: true, stopPropagation })).toBe(true)
    expect(guardModifiedMenuTriggerKey({ key: "Enter", ctrlKey: true, stopPropagation })).toBe(true)
    expect(guardModifiedMenuTriggerKey({ key: " ", altKey: true, stopPropagation })).toBe(true)
    expect(guardModifiedMenuTriggerKey({ key: "Enter", keyCode: 229, stopPropagation })).toBe(true)
    expect(guardModifiedMenuTriggerKey({ key: "ArrowLeft", altKey: true, stopPropagation }, true)).toBe(true)
    expect(stopped).toBe(5)

    expect(guardModifiedMenuTriggerKey({ key: "ArrowLeft", altKey: true, stopPropagation }, false)).toBe(false)
    expect(guardModifiedMenuTriggerKey({ key: "Enter", stopPropagation })).toBe(false)
    expect(guardModifiedMenuTriggerKey({ key: "ArrowDown", stopPropagation }, true)).toBe(false)
    expect(guardModifiedMenuTriggerKey({ key: "f", altKey: true, stopPropagation }, true)).toBe(false)
    expect(stopped).toBe(5)
  })

  test("containDismissableLayerEscape stops plain Escape propagation without preventing default for Kobalte document dismissal", () => {
    let stopped = 0
    const stopPropagation = () => { stopped++ }

    expect(containDismissableLayerEscape({ key: "Escape", stopPropagation })).toBe(true)
    expect(stopped).toBe(1)

    expect(containDismissableLayerEscape({ key: "Escape", defaultPrevented: true, stopPropagation })).toBe(false)
    expect(containDismissableLayerEscape({ key: "Escape", ctrlKey: true, stopPropagation })).toBe(false)
    expect(containDismissableLayerEscape({ key: "Escape", shiftKey: true, stopPropagation })).toBe(false)
    expect(containDismissableLayerEscape({ key: "Escape", isComposing: true, stopPropagation })).toBe(false)
    expect(containDismissableLayerEscape({ key: "Escape", keyCode: 229, stopPropagation })).toBe(false)
    expect(containDismissableLayerEscape({ key: "Enter", stopPropagation })).toBe(false)
    expect(stopped).toBe(1)
  })
})
