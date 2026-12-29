import { createEffect, createMemo, createSignal, untrack, onCleanup } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import { rsiRevision, wakeInbox } from "../services/rsi-event-inbox"
import {
  applyRsiConversationStreamEvent, closeRsiGatewayConversation, connectRsiConversationStream, rsiConversationSettled,
  rsiGatewayConversationOpen, rsiGatewayConversationTarget, selectRsiGatewayConversation,
} from "../services/rsi-gateway-conversation"
import {
  cancelRsiOperation, fetchRsiConversation, fetchRsiConversations, fetchRsiGenerationDiff, fetchRsiOverview,
  promoteRsiCommit, RSI_CONVERSATION_HISTORY_LIMIT, rollbackRsiGenome, triggerRsiEvolution,
  type RsiConversationSnapshot, type RsiConversationSummary, type RsiEvolveResponse,
} from "../services/rsi-genome"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { localeTag, t } from "../utils/i18n"

function createConversationReader() {
  const [snapshot, setSnapshot] = createSignal<RsiConversationSnapshot | null>(null)
  const [history, setHistory] = createSignal<RsiConversationSummary[]>([])
  const [historyError, setHistoryError] = createSignal(false)
  const [loadError, setLoadError] = createSignal(false)
  const [empty, setEmpty] = createSignal(false)
  const [reconnecting, setReconnecting] = createSignal(false)
  const [refresh, setRefresh] = createSignal(0)
  const retry = () => setRefresh((value) => value + 1)
  onCleanup(onAuthChange(closeRsiGatewayConversation))

  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    if (!target) {
      setHistory([])
      setHistoryError(false)
      return
    }
    rsiRevision()
    refresh()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    void fetchRsiConversations({
      scope: target.scope,
      projectID: target.projectID,
      directory: target.projectDirectory,
      limit: RSI_CONVERSATION_HISTORY_LIMIT,
      authority,
      signal: controller.signal,
    }).then(
      ({ conversations }) => {
        if (!current()) return
        setHistoryError(false)
        setHistory(conversations)
        if (target.correlationID) return
        const latest =
          conversations.find((item) => item.status === "running" || item.status === "staged") ?? conversations[0]
        if (latest) selectRsiGatewayConversation(latest.correlationID)
        else setEmpty(true)
      },
      () => {
        if (current()) setHistoryError(true)
      },
    )
  })

  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    refresh()
    setSnapshot(null)
    setReconnecting(false)
    setLoadError(false)
    setEmpty(false)
    if (!target?.correlationID) return
    const id = target.correlationID
    const authority = captureApiAuthority()
    const controller = new AbortController()
    let dispose: (() => void) | undefined
    onCleanup(() => {
      controller.abort()
      dispose?.()
    })
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    const matches = (data: RsiConversationSnapshot) =>
      data.correlationID === id && data.scope === target.scope && data.projectID === target.projectID

    const revisionAtRead = untrack(rsiRevision)
    // The first stream frame is a fresh snapshot, including anything emitted during the initial read.
    void fetchRsiConversation(id, { authority, signal: controller.signal }).then(
      (data) => {
        if (!current()) return
        if (!matches(data)) return setLoadError(true)
        setSnapshot(applyRsiConversationStreamEvent(null, { type: "conversation.connected", snapshot: data }))
        if (rsiConversationSettled(data.status)) {
          if (revisionAtRead !== rsiRevision()) retry()
          return
        }
        dispose = connectRsiConversationStream(id, authority, {
          onConnection: (connected) => setReconnecting(!connected),
          onError: () => setReconnecting(true),
          onPermanentFailure: () => {
            if (!current()) return
            setReconnecting(false)
            void fetchRsiConversation(id, { authority, signal: controller.signal }).then(
              (latest) => {
                if (!current() || !matches(latest)) return
                setSnapshot(applyRsiConversationStreamEvent(null, { type: "conversation.connected", snapshot: latest }))
              },
              () => {
                if (current()) setLoadError(true)
              },
            )
          },
          onEvent(event) {
            if (!current() || ("snapshot" in event && !matches(event.snapshot))) return
            setReconnecting(false)
            return setSnapshot((prior) => applyRsiConversationStreamEvent(prior, event))
          },
        })
      },
      () => {
        if (current()) setLoadError(true)
      },
    )
  })
  // The stream retires on settlement. Refresh when deployment changes on a
  // settled view or when the stream is reconnecting while global RSI state advances.
  createEffect((previous: number | undefined) => {
    const revision = rsiRevision()
    const selected = untrack(snapshot)
    if (
      previous !== undefined &&
      revision !== previous &&
      selected &&
      (rsiConversationSettled(selected.status) || untrack(reconnecting))
    ) {
      retry()
    }
    return revision
  })
  const conversations = createMemo(() => {
    const selected = snapshot()
    const items = history()
    if (!selected || items.some((item) => item.correlationID === selected.correlationID)) return items
    return [selected, ...items]
  })
  return { snapshot, conversations, historyError, empty, loadError, reconnecting, retry }
}

type Action = "start" | "approve" | "reject" | "cancel" | "rollback"

export function createGatewayController() {
  const { snapshot, conversations, historyError, empty, loadError, reconnecting, retry } = createConversationReader()
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal<{ tone: "info" | "error"; key: string; reason?: string; diagnostic?: string }>()
  const [note, setNote] = createSignal("")
  const [diff, setDiff] = createSignal<{ loading: boolean; content?: string; error?: boolean }>()
  let diffRequest: AbortController | undefined
  let body: HTMLDivElement | undefined
  let composerInput: HTMLInputElement | undefined
  let restoreComposerAfterSubmit: {
    correlationID: string
    authority: ReturnType<typeof captureApiAuthority>
  } | undefined
  let discardConfirmation: AbortController | undefined
  let follow = true
  const scroll = createAnimationFrameScheduler(() => {
    if (body && follow) body.scrollTop = body.scrollHeight
  })
  function closeDiff() {
    diffRequest?.abort()
    setDiff()
  }

  createEffect(() => {
    rsiGatewayConversationTarget()
    follow = true
    setBusy(false)
    setNotice()
    setNote("")
    closeDiff()
    onCleanup(() => {
      discardConfirmation?.abort()
      discardConfirmation = undefined
      diffRequest?.abort()
      scroll.cancel()
    })
  })
  createEffect(() => {
    snapshot()?.messages
    diff()
    if (rsiGatewayConversationOpen()) scroll.schedule()
  })
  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    const pending = restoreComposerAfterSubmit
    if (!pending) return
    if (!target || target.correlationID !== pending.correlationID || !isApiAuthorityCurrent(pending.authority)) {
      restoreComposerAfterSubmit = undefined
      return
    }
    if (snapshot()?.correlationID !== pending.correlationID || !settled()) return
    restoreComposerAfterSubmit = undefined
    queueMicrotask(() => {
      if (target !== rsiGatewayConversationTarget() || !isApiAuthorityCurrent(pending.authority) ||
          snapshot()?.correlationID !== pending.correlationID || !settled()) return
      const active = document.activeElement
      if (active && active !== document.body && active !== body) return
      if (composerInput?.isConnected) composerInput.focus({ preventScroll: true })
    })
  })

  async function confirmDeparture(leave: () => void) {
    const target = rsiGatewayConversationTarget()
    if (!target || discardConfirmation) return
    const draft = note()
    if (draft.trim()) {
      const authority = captureApiAuthority()
      const controller = discardConfirmation = new AbortController()
      const current = () => !controller.signal.aborted && target === rsiGatewayConversationTarget() &&
        isApiAuthorityCurrent(authority) && note() === draft
      try {
        const result = await showAppDialog({
          title: t("mission_board.unsaved.title"),
          message: t("mission_board.unsaved.message"),
          kind: "warning", cancel: true,
          cancelLabel: t("mission_board.unsaved.keep"),
          okLabel: t("mission_board.unsaved.discard"), okTone: "danger",
          openingGuard: current, signal: controller.signal,
          returnFocusTarget: () => current() ? composerInput ?? null : null,
        })
        if (!result.confirmed || !current()) return
      } catch (error) {
        if (current()) setNotice({ tone: "error", key: "rsi.action_failed", diagnostic: String(error) })
        return
      } finally {
        if (discardConfirmation === controller) discardConfirmation = undefined
      }
    }
    leave()
  }

  function selectHistory(correlationID: string) {
    if (busy() || rsiGatewayConversationTarget()?.correlationID === correlationID) return
    return confirmDeparture(() => {
      if (!busy()) selectRsiGatewayConversation(correlationID)
    })
  }

  const dismiss = () => void confirmDeparture(closeRsiGatewayConversation)

  async function viewDiff() {
    const data = snapshot()
    const commitSha = data?.stagedOperation?.candidateCommit ?? data?.commitSha
    if (!data || !commitSha) return
    closeDiff()
    const controller = new AbortController()
    diffRequest = controller
    const authority = captureApiAuthority()
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    follow = true
    setDiff({ loading: true })
    try {
      const result = await fetchRsiGenerationDiff({
        scope: data.scope,
        projectID: data.projectID,
        commitSha,
        baseCommitSha: data.stagedOperation?.baseCommitSha ?? data.baseCommitSha ?? undefined,
        authority,
        signal: controller.signal,
      })
      if (current()) setDiff({ loading: false, content: result.diffText })
    } catch {
      if (current()) setDiff({ loading: false, error: true })
    }
  }

  async function act(action: Action) {
    const target = rsiGatewayConversationTarget()
    if (!target || busy()) return
    const data = snapshot()
    const cancelID = action === "cancel" ? data?.activeOperationID : undefined
    if (action === "cancel" && !cancelID) return
    const authority = captureApiAuthority()
    const current = () => target === rsiGatewayConversationTarget() && isApiAuthorityCurrent(authority)
    const base = { scope: target.scope, projectID: target.projectID, authority }
    const guidance = note().trim()
    setBusy(true)
    setNotice()
    try {
      let operation: RsiEvolveResponse
      if (action === "approve" || action === "reject") {
        const staged = data?.stagedOperation
        if (!staged) return
        const input = { ...base, expected: staged.deployment }
        operation =
          action === "approve"
            ? await promoteRsiCommit({
                ...input,
                stagedOperationID: staged.operationID,
                candidateCommit: staged.candidateCommit,
              })
            : await cancelRsiOperation(staged.operationID, input)
      } else if (action === "rollback") {
        const rollback = data?.rollbackTarget
        if (!rollback) return
        operation = await rollbackRsiGenome({
          ...base,
          expected: rollback.deployment,
          targetActivationID: rollback.targetActivationID,
          reason: t("rsi.lineage.reason", { id: rollback.activationID }),
        })
      } else {
        const overview = await fetchRsiOverview({ ...base, directory: target.projectDirectory })
        if (!current()) return
        const pointer = target.scope === "global" ? overview.global : overview.project
        if (!pointer || pointer.projectID !== target.projectID) {
          setNotice({ tone: "error", key: "rsi.operation.refresh" })
          return
        }
        const input = { ...base, expected: pointer.deployment }
        if (action === "cancel") {
          const selected = snapshot()
          if (!cancelID || selected?.correlationID !== target.correlationID || selected?.activeOperationID !== cancelID) return
          operation = await cancelRsiOperation(cancelID, input)
          if (snapshot()?.activeOperationID !== cancelID) return
        } else {
          operation = await triggerRsiEvolution({ ...input, mode: "curate", ...(guidance ? { note: guidance } : {}) })
        }
      }
      if (!current()) return
      wakeInbox()
      if (action === "start") {
        const hadComposerFocus = composerInput?.closest("form")?.contains(document.activeElement)
        if (hadComposerFocus) {
          restoreComposerAfterSubmit = { correlationID: operation.correlationID, authority }
          body?.focus({ preventScroll: true })
        }
        selectRsiGatewayConversation(operation.correlationID)
        if (data) setNotice({ tone: "info", key: "rsi.chat.submitted" })
        return
      }
      setNotice({
        tone: ["failed", "conflict", "rejected"].includes(operation.state) ? "error" : "info",
        key: `rsi.operation.${operation.state}`, reason: operation.reasonCode,
      })
      if (action === "rollback") retry()
    } catch (error) {
      if (!current() || (action === "cancel" && snapshot()?.activeOperationID !== cancelID)) return
      const conflict = error instanceof ApiError && error.status === 409
      setNotice({ tone: "error", key: conflict ? "rsi.operation.refresh" : "rsi.action_failed", diagnostic: String(error) })
      if (conflict) retry()
    } finally {
      if (current()) setBusy(false)
    }
  }

  const selected = () =>
    conversations().find((item) => item.correlationID === rsiGatewayConversationTarget()?.correlationID)
  const failed = () => loadError() || (!rsiGatewayConversationTarget()?.correlationID && historyError())
  const settled = () => {
    const status = snapshot()?.status
    return status && rsiConversationSettled(status)
  }
  const canCompare = () => !!(snapshot()?.stagedOperation || (settled() && snapshot()?.commitSha))
  const money = createMemo(
    () =>
      new Intl.NumberFormat(localeTag(), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      }),
  )

  return {
    snapshot, conversations, historyError, empty, loadError, reconnecting, retry, busy, notice,
    note, setNote, diff, closeDiff, selectHistory, dismiss, viewDiff, act, selected, failed, settled, canCompare, money,
    bindBody: (el: HTMLDivElement) => { body = el },
    bindComposer: (el: HTMLInputElement) => { composerInput = el },
    trackScroll: (node: HTMLDivElement) => { follow = node.scrollHeight - node.clientHeight - node.scrollTop < 48 },
  }
}
