import { isPlainEscapeKey } from "../../utils/keyboard"

export interface InlineFormEscapeEventLike {
  key: string
  keyCode?: number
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
  if (event.defaultPrevented || !isPlainEscapeKey(event)) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  if (!busy) onDismiss()
  return true
}

export interface ProviderRowEscapeEventLike extends InlineFormEscapeEventLike {
  target?: { closest?: (selector: string) => unknown } | EventTarget | null
}

/**
 * Consume plain Escape inside a provider configuration region so expanded
 * catalog controls collapse cleanly and return focus to search (or the row's
 * Configure toggle) instead of dismissing the entire Settings dialog.
 */
export function handleProviderRowEscape(
  event: ProviderRowEscapeEventLike,
  options: {
    expanded: boolean
    collapse: () => void
    returnToSearch: () => boolean
    returnToConfigure: () => boolean
  },
): boolean {
  if (event.defaultPrevented || !isPlainEscapeKey(event)) {
    return false
  }
  const target = event.target as { closest?: (selector: string) => unknown } | null | undefined
  if (
    typeof target?.closest === "function" &&
    target.closest('[aria-expanded="true"][aria-haspopup], [role="listbox"], :popover-open')
  ) {
    return false
  }
  if (!options.expanded) {
    if (!options.returnToSearch()) return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  event.preventDefault()
  event.stopPropagation()
  options.collapse()
  if (!options.returnToSearch()) {
    options.returnToConfigure()
  }
  return true
}
