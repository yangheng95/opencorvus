import { activeTaskID, boardStore } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api-state"
import { createSignal, onCleanup } from "solid-js"

import { sessions } from "../services/tree/indexes"
import type { CardNode } from "../store/card-tree"
import { collectCardText } from "../utils/card-tree"
import { t } from "../utils/i18n"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { createClipboardCopy } from "../components/ui/clipboard-copy"

export interface UseCardHeadActionsInput {
  node: () => CardNode
  onRewind?: (cursorTime: number, anchorID: string) => Promise<void>
  onAgentCancel?: (sessionID: string) => Promise<void>
  agentSessionID?: () => string | undefined
}

export interface UseCardHeadActionsOutput {
  state: {
    copied: () => boolean
    rewinding: () => boolean
    cancelling: () => boolean
  }
  caps: {
    canCopy: () => boolean
    canRewind: () => boolean
    canCancel: () => boolean
  }
  onCopy: (e?: Event) => void
  onRewind: (e?: Event) => void
  onAgentCancel: (e?: Event) => void
  labels: {
    copy: () => string
    copied: () => string
    rewind: () => string
    cancel: () => string
  }
}

function isStageCard(node: CardNode): boolean {
  return node.kind === "agent"
}

function cardHeadActionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function reportCardHeadActionError(owner: string, nodeID: string, error: unknown): void {
  reportError({
    id: `card-head:${owner}:${nodeID}`,
    title: t("common.error"),
    message: cardHeadActionErrorMessage(error),
    details: formatErrorDetails(error),
  })
}

function runCardHeadAction(owner: string, nodeID: string, action: () => void | Promise<void>): void {
  try {
    void Promise.resolve(action()).catch((error) => reportCardHeadActionError(owner, nodeID, error))
  } catch (error) {
    reportCardHeadActionError(owner, nodeID, error)
  }
}

export function useCardHeadActions(input: UseCardHeadActionsInput): UseCardHeadActionsOutput {
  const clipboard = createClipboardCopy({
    text: () => collectCardText(input.node()),
    label: () => t("common.copy"),
    diagnosticID: "card-head",
  })
  const [rewinding, setRewinding] = createSignal(false)
  let disposed = false
  onCleanup(() => { disposed = true })
  const [pendingCancel, setPendingCancel] = createSignal<() => boolean>()
  const cancelling = () => pendingCancel()?.() === true

  const canCopy = () => !!collectCardText(input.node())
  const canRewind = () => {
    const node = input.node()
    return !!activeTaskID() && !!input.onRewind && isStageCard(node) && typeof node.time === "number" && node.time > 0
  }
  const canCancel = () => {
    const sessionID = input.agentSessionID?.()
    if (!activeTaskID() || !sessionID || !input.onAgentCancel || input.node().status !== "running") return false
    const inputMessageID = sessions.get(sessionID)?.activeOccurrenceInputMessageID
    return !boardStore.board?.executionProjection?.occurrences.some((entry) =>
      entry.sessionID === sessionID && entry.inputMessageID === inputMessageID && entry.latest?.status.type === "terminal")
  }

  const onCopy = (event?: Event) => {
    event?.stopPropagation()
    if (canCopy()) void clipboard.copy()
  }

  const onRewind = (event?: Event) => {
    event?.stopPropagation()
    if (!input.onRewind || !canRewind() || rewinding()) return
    runCardHeadAction("rewind", input.node().id, async () => {
      const authority = captureApiAuthority()
      const epoch = boardStore.selectEpoch
      const taskID = activeTaskID()
      const { time, id } = input.node()
      const choice = await showAppDialog({
        title: t("card.rewind_confirm.title"),
        message: t("card.rewind_confirm.message"),
        okLabel: t("card.rewind_confirm.apply"),
        cancel: true,
        cancelLabel: t("common.cancel"),
      })
      if (!choice.confirmed || !isApiAuthorityCurrent(authority) || epoch !== boardStore.selectEpoch || taskID !== activeTaskID()) return
      setRewinding(true)
      try {
        await input.onRewind!(time, id)
      } catch (error) {
        reportError({
          id: `card-rewind:${input.node().id}`,
          title: t("card.rewind_failed_title"),
          message: t("card.rewind_failed_message"),
          details: formatErrorDetails(error),
        })
      } finally {
        setTimeout(() => setRewinding(false), 800)
      }
    })
  }

  const onAgentCancel = (event?: Event) => {
    event?.stopPropagation()
    const sessionID = input.agentSessionID?.()
    if (!sessionID || !input.onAgentCancel || !canCancel() || cancelling()) return
    const authority = captureApiAuthority()
    const epoch = boardStore.selectEpoch
    const id = input.node().id
    const inputMessageID = sessions.get(sessionID)?.activeOccurrenceInputMessageID
    const current = () => !disposed && isApiAuthorityCurrent(authority) && epoch === boardStore.selectEpoch &&
      input.node().id === id && input.agentSessionID?.() === sessionID && canCancel() &&
      sessions.get(sessionID)?.activeOccurrenceInputMessageID === inputMessageID
    if (!current()) return
    runCardHeadAction("agent-cancel", id, async () => {
      setPendingCancel(() => current)
      try {
        await input.onAgentCancel!(sessionID)
      } catch (error) {
        if (pendingCancel() !== current || !current()) return
        setPendingCancel(undefined)
        reportError({
          id: `card-agent-cancel:${id}`,
          title: t("work_ledger.action_failed_title"),
          message: t("work_ledger.action_failed_message", { title: t("card.agent_cancel") }),
          details: formatErrorDetails(error),
        })
      }
    })
  }

  return {
    state: {
      copied: clipboard.copied,
      rewinding,
      cancelling,
    },
    caps: {
      canCopy,
      canRewind,
      canCancel,
    },
    onCopy,
    onRewind,
    onAgentCancel,
    labels: {
      copy: () => t("common.copy"),
      copied: () => t("common.copied"),
      rewind: () => t("card.rewind"),
      cancel: () => t(cancelling() ? "task.cancelling_button_title" : "card.agent_cancel"),
    },
  }
}
