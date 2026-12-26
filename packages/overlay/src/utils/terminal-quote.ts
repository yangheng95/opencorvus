export type TerminalChatQuoteMode = "auto" | "recent"

/**
 * Single authoritative terminal-to-chat quote resolver.
 * - `"auto"` (toolbar & Ctrl+Shift+L): prefers an explicit nonblank selection, falling back to recent output.
 * - `"recent"` (exit banner "Send recent terminal output to chat"): always quotes recent output, matching its label.
 */
export function resolveTerminalChatQuote(input: {
  mode: TerminalChatQuoteMode
  selection: string
  recentOutput: string
}): { text: string; fromSelection: boolean } {
  if (input.mode === "auto" && input.selection.trim()) {
    return { text: input.selection, fromSelection: true }
  }
  return { text: input.recentOutput, fromSelection: false }
}

/**
 * Primary terminal tabs own their remote PTY lifetime through the Right Dock's
 * explicit close/restart actions, never through transient project switches or
 * view retirement; only ephemeral non-primary split panes terminate on retire.
 */
export function shouldTerminateTerminalOnRetire(primary: boolean): boolean {
  return !primary
}
