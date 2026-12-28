/**
 * Single source of truth for deciding whether toggling a split terminal pane
 * should transfer browser keyboard focus to the newly focused pane.
 */
export function shouldTransferSplitFocus(input: {
  activeInsidePanel: boolean
  targetFocused: boolean
  panelActive: boolean
}): boolean {
  return input.activeInsidePanel && input.targetFocused && input.panelActive
}
