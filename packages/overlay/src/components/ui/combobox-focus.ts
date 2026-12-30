export interface ComboboxFocusInput {
  focusedKey: string | null
  hasFocusedItem: boolean
  firstKey: string | null
  retainedKey?: string
  hasRetainedItem?: boolean
  provisionalAutoFocusKey: string | null
  loadingLeadingOptions: boolean
}

export interface ComboboxFocusDecision {
  nextFocusedKey?: string | null
  nextProvisionalAutoFocusKey: string | null
}

/**
 * Computes whether a Combobox should update its active option after its
 * collection changes.
 *
 * When leading async options are still loading (e.g. Work Ledger rows in the
 * Command Palette), the first static option is focused provisionally so the
 * surface stays immediately usable. Once leading results arrive—provided the
 * user has not explicitly navigated away—focus advances to the new top item
 * and pins there so subsequent background refreshes never hijack focus.
 */
export function shouldPreserveTextInputEdgeKey(input: {
  key: string
  value: string
  targetIsList?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
}): boolean {
  if (input.key !== "Home" && input.key !== "End") return false
  if (input.targetIsList) return false
  if (input.altKey || input.ctrlKey || input.metaKey || input.shiftKey) return false
  return input.value.length > 0
}

export function resolveComboboxFocusedKey(input: ComboboxFocusInput): ComboboxFocusDecision {
  const {
    focusedKey,
    hasFocusedItem,
    firstKey,
    retainedKey,
    hasRetainedItem,
    provisionalAutoFocusKey,
    loadingLeadingOptions,
  } = input

  if (hasFocusedItem && focusedKey != null) {
    if (provisionalAutoFocusKey != null && focusedKey === provisionalAutoFocusKey) {
      if (firstKey != null && firstKey !== focusedKey) {
        return {
          nextFocusedKey: firstKey,
          nextProvisionalAutoFocusKey: loadingLeadingOptions ? firstKey : null,
        }
      }
      return {
        nextProvisionalAutoFocusKey: loadingLeadingOptions ? provisionalAutoFocusKey : null,
      }
    }
    return { nextProvisionalAutoFocusKey: null }
  }

  const useRetained = retainedKey != null && Boolean(hasRetainedItem)
  const target = useRetained ? retainedKey! : firstKey
  return {
    nextFocusedKey: target,
    nextProvisionalAutoFocusKey:
      loadingLeadingOptions && !useRetained && target != null ? target : null,
  }
}
