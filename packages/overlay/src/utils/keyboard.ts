/**
 * Reports whether a keyboard event still belongs to an Input Method Editor
 * (IME) composition before dispatching a keyboard shortcut.
 *
 * macOS WebKit can emit the Enter keydown that accepts a composition after
 * `compositionend`, so `isComposing` is already false. In that documented
 * event sequence, key code 229 identifies the input method's Process event.
 */
export function isImeKeyboardEvent(
  event: Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">>,
): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229
}

/**
 * Determines how Escape behaves inside a clearable search field hosted by a
 * dismissible panel or popover: clear a non-empty query first, and dismiss the
 * host surface only once the query is already empty.
 */
export function resolveClearableSearchEscape(value: string): "clear" | "close" {
  return value.length > 0 ? "clear" : "close"
}

/**
 * Reports whether a keydown inside an input form hosted by a dropdown menu
 * should stop propagation so menu typeahead/navigation does not hijack input
 * editing, while still allowing non-IME Escape to bubble and dismiss the menu.
 */
export function shouldStopDropdownFormKeyDown(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "keyCode">,
): boolean {
  return event.key !== "Escape" || isImeKeyboardEvent(event)
}

export interface FormSubmitKeyEventLike {
  key: string
  keyCode?: number
  defaultPrevented?: boolean
  isComposing?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}

/**
 * Reports whether a keydown event is an explicit form-submit shortcut:
 * - single-line inputs (`multiline = false`): non-IME Enter (plain or Ctrl/Cmd+Enter, without Alt/Shift)
 * - multiline textareas (`multiline = true`): non-IME Ctrl+Enter or Cmd+Enter (without Alt/Shift)
 */
export function isFormSubmitShortcut(
  event: FormSubmitKeyEventLike,
  multiline = false,
): boolean {
  if (
    event.key !== "Enter" ||
    event.defaultPrevented ||
    isImeKeyboardEvent(event) ||
    event.altKey ||
    event.shiftKey
  ) {
    return false
  }
  return multiline ? Boolean(event.ctrlKey || event.metaKey) : true
}

export interface ImeEnterEventLike {
  key: string
  keyCode?: number
  isComposing?: boolean
  preventDefault(): void
}

/**
 * Prevents native HTML `<form>` submission when Enter confirms an active Input
 * Method Editor (IME) composition (including macOS WebKit Process keyCode 229).
 */
export function guardImeFormEnter(event: ImeEnterEventLike): boolean {
  if (event.key !== "Enter" || !isImeKeyboardEvent(event)) return false
  event.preventDefault()
  return true
}

/**
 * Reports whether a keydown event is an unmodified, non-IME Escape press
 * suitable for dismissing a dialog, popover, or clearing an active search draft.
 */
export function isPlainEscapeKey(
  event: Partial<Pick<KeyboardEvent, "key" | "keyCode" | "isComposing" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">>,
): boolean {
  return (
    event.key === "Escape" &&
    !isImeKeyboardEvent(event) &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  )
}

export interface NativeSearchEscapeEventLike {
  key: string
  keyCode?: number
  isComposing?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  preventDefault(): void
}

/**
 * Prevents Chromium/WebKit's native `<input type="search">` Escape handler from
 * wiping the query on modified Escape presses (Ctrl/Alt/Shift/Meta+Escape)
 * while leaving IME composition and plain Escape handling intact.
 */
export function guardModifiedSearchEscape(event: NativeSearchEscapeEventLike): boolean {
  if (event.key !== "Escape" || isImeKeyboardEvent(event) || isPlainEscapeKey(event)) return false
  event.preventDefault()
  return true
}

export type DocumentFindKeyAction = "open" | "close" | "step-next" | "step-previous" | null

/**
 * Resolves document-scoped find shortcuts (`Ctrl/Cmd+F`, `Ctrl/Cmd+G`, `F3`,
 * `Enter` in the find input, and plain `Escape`) while ignoring IME/modified
 * Escape and letting a clearable find input clear a non-empty query before
 * closing the find bar.
 */
export function resolveDocumentFindKeyAction(
  event: FormSubmitKeyEventLike,
  state: { opened: boolean; query: string; inInput: boolean },
): DocumentFindKeyAction {
  if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey) return null
  const mod = Boolean(event.ctrlKey || event.metaKey)
  const key = event.key.toLowerCase()
  const open = mod && !event.shiftKey && key === "f"
  const close = isPlainEscapeKey(event) && state.opened
  const repeat = mod ? key === "g" : event.key === "F3" || (event.key === "Enter" && state.inInput)
  if (close && state.inInput && resolveClearableSearchEscape(state.query) === "clear") {
    return null
  }
  if (!open && !close && !repeat) return null
  if (close) return "close"
  if (open || !state.query.trim()) return "open"
  return event.shiftKey ? "step-previous" : "step-next"
}
