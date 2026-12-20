import { activeTaskID, boardStore } from "../store/board"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api-state"
import { createSignal } from "solid-js"

import type { CardNode } from "../store/card-tree"
import { collectCardText } from "../utils/card-tree"
import { t } from "../utils/i18n"
import { showAppDialog } from "../services/app-dialog"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { copyText } from "../services/clipboard"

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

async function writeClipboard(text: string): Promise<boolean> {
  if (!text) return false
  await copyText(text)
  return true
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
  const [copied, setCopied] = createSignal(false)
  const [rewinding, setRewinding] = createSignal(false)
  const [cancelling, setCancelling] = createSignal(false)

  const canCopy = () => !!collectCardText(input.node())
  const canRewind = () => {
    const node = input.node()
    return !!activeTaskID() && !!input.onRewind && isStageCard(node) && typeof node.time === "number" && node.time > 0
  }
  const canCancel = () => input.node().status === "running" && !!input.onAgentCancel && !!input.agentSessionID?.()

  const onCopy = (event?: Event) => {
    event?.stopPropagation()
    runCardHeadAction("copy", input.node().id, async () => {
      const text = collectCardText(input.node())
      if (!text) return
      const ok = await writeClipboard(text)
      if (!ok) return
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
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
    if (!sessionID || !input.onAgentCancel || cancelling()) return
    runCardHeadAction("agent-cancel", input.node().id, async () => {
      setCancelling(true)
      try {
        await input.onAgentCancel!(sessionID)
      } finally {
        setTimeout(() => setCancelling(false), 800)
      }
    })
  }

  return {
    state: {
      copied,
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
      cancel: () => t("card.agent_cancel"),
    },
  }
}
