export interface InlineFormEscapeEventLike {
  key: string
  defaultPrevented: boolean
  isComposing?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  preventDefault(): void
  stopPropagation(): void
}

/**
 * Consume plain Escape inside an inline Settings form so it dismisses the form
 * (or preserves an in-flight save) instead of bubbling to ConfigDialogHost and
 * closing the entire Settings overlay.
 */
export function handleInlineFormEscape(
  event: InlineFormEscapeEventLike,
  onDismiss: () => void,
  busy = false,
): boolean {
  if (
    event.key !== "Escape" ||
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  if (!busy) onDismiss()
  return true
}
