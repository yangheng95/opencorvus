import { createEffect, createRoot } from "solid-js"
import { showAppDialog } from "./app-dialog"
import {
  ownsTerminalCommands,
  shouldConfirmTerminalClose,
  terminalCommandSnapshot,
  terminalTabState,
  type PaneCommand,
} from "./pty"
import { t } from "../utils/i18n"

export type TerminalCloseConfirmScope = "tab" | "pane" | "session"

export interface TerminalCloseConfirmTarget {
  tabID: string
  paneIndex?: number
  scope?: TerminalCloseConfirmScope
  title: string
  ptyID?: string
  commands: readonly PaneCommand[]
}

export function terminalCloseConfirmMessageKey(
  target: Pick<TerminalCloseConfirmTarget, "paneIndex" | "scope">,
  identified = true,
): string {
  const scope: TerminalCloseConfirmScope = target.scope ?? (target.paneIndex !== undefined ? "pane" : "tab")
  if (!identified) {
    if (scope === "pane") return "terminal.close_running_pane_generic_message"
    if (scope === "session") return "terminal.replace_running_generic_message"
    return "terminal.close_running_generic_message"
  }
  if (scope === "pane") return "terminal.close_running_pane_message"
  if (scope === "session") return "terminal.replace_running_message"
  return "terminal.close_running_message"
}

export type TerminalCloseConfirmOutcome = "confirmed" | "cancelled" | "settled" | "stale"

export function hasRunningTerminalConfirmTarget(targets: readonly TerminalCloseConfirmTarget[]): boolean {
  return targets.some((target) => {
    const state = terminalTabState(target.tabID)
    if (target.ptyID !== undefined && state?.ptyID !== target.ptyID) return false
    if (target.paneIndex === undefined && (state?.status === "exited" || state?.status === "missing")) {
      return false
    }
    const current = terminalCommandSnapshot(target.tabID, target.paneIndex)
    return shouldConfirmTerminalClose(current.map((item) => item.command))
  })
}

/**
 * Show a reactive close-running-terminal warning dialog that automatically
 * dismisses if the snapshotted commands finish or the terminal exits while the
 * confirmation is on screen, while keeping TOCTOU ownership validation when
 * the user explicitly confirms.
 */
export async function confirmRunningTerminalClose(input: {
  targets: readonly TerminalCloseConfirmTarget[]
  isCurrent: () => boolean
}): Promise<TerminalCloseConfirmOutcome> {
  const messages = input.targets.flatMap((target) => {
    const { title, commands } = target
    if (!shouldConfirmTerminalClose(commands.map((item) => item.command))) return []
    return commands.map(({ command, commandIdentified }) => {
      const identified = commandIdentified !== false
      const key = terminalCloseConfirmMessageKey(target, identified)
      return identified ? t(key, { title, command }) : t(key, { title })
    })
  })
  if (messages.length === 0) return "confirmed"

  const controller = new AbortController()
  let autoDismissed: "settled" | "stale" | undefined
  const stopObserver = createRoot((dispose) => {
    createEffect(() => {
      if (!input.isCurrent()) {
        autoDismissed = "stale"
        controller.abort()
        return
      }
      if (!hasRunningTerminalConfirmTarget(input.targets)) {
        autoDismissed = "settled"
        controller.abort()
      }
    })
    return dispose
  })

  try {
    const result = await showAppDialog({
      kind: "warning",
      title: t("terminal.close_running_title"),
      message: messages.join("\n\n"),
      cancel: true,
      okLabel: t("terminal.close_running_confirm"),
      okTone: "danger",
      openingGuard: input.isCurrent,
      signal: controller.signal,
    })
    if (autoDismissed) return autoDismissed
    if (!input.isCurrent()) return "stale"
    if (!result.confirmed) return "cancelled"
    const ownershipMatches = input.targets.every(
      (target) =>
        (target.ptyID === undefined || terminalTabState(target.tabID)?.ptyID === target.ptyID) &&
        ownsTerminalCommands(target.tabID, target.commands, target.paneIndex),
    )
    return ownershipMatches ? "confirmed" : "stale"
  } finally {
    stopObserver()
  }
}
